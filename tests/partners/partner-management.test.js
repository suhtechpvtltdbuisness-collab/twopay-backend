import { AuditLog } from '../../src/modules/audit-logs/audit-log.model.js';
import { PartnerInquiry } from '../../src/modules/partner-inquiries/inquiry.model.js';
import { Partner } from '../../src/modules/partners/partner.model.js';
import {
  bearer,
  buildTestApp,
  CAPTCHA_TEXT,
  connectTestDependencies,
  disconnectTestDependencies,
  newCaptcha,
  resetDatabase,
} from '../helpers/test-app.js';
import { createPartnerActors, startReview } from '../helpers/partner-fixtures.js';

beforeAll(connectTestDependencies);
afterAll(disconnectTestDependencies);

let ctx;
let actors;
let partnerId;
beforeEach(async () => {
  await resetDatabase();
  ctx = buildTestApp();
  actors = await createPartnerActors(ctx);
  partnerId = await startReview(ctx, actors.admin);
});

const url = (suffix = '', id = partnerId) => `/api/v1/admin/partners/${id}${suffix}`;
const approve = (auth = actors.root, body = {}) => ctx.api().post(url('/approve')).set(auth).send(body);
const reject = (auth = actors.root) => ctx.api().post(url('/reject')).set(auth).send({ reason: 'Not verified' });
const setStatus = (status, auth = actors.admin) =>
  ctx.api().patch(url('/status')).set(auth).send({ status, reason: 'Review' });
const linkToken = () => /#token=([\w-]+)/.exec(ctx.outbox.email.at(-1).text)[1];
const setPassword = (newPassword = 'partner-chosen-pass-1') =>
  ctx.api().post('/api/v1/b2b/auth/reset-password').send({ token: linkToken(), newPassword });
const login = async (username, password = 'partner-chosen-pass-1') =>
  ctx
    .api()
    .post('/api/v1/b2b/auth/login')
    .send({ username, password, captchaId: await newCaptcha(ctx), captchaAnswer: CAPTCHA_TEXT });

async function activate() {
  await approve(actors.root, { username: 'example.travels' }).expect(200);
  await setPassword().expect(200);
  const res = await login('example.travels');
  expect(res.status).toBe(200);
  return bearer(res);
}

const partnerMe = (auth) => ctx.api().get('/api/v1/b2b/auth/me').set(auth);

describe('approval', () => {
  it('is the only way to an active, usable account', async () => {
    const before = (await Partner.findById(partnerId)).username;
    expect((await login(before, 'anything-at-all-1')).status).toBe(401);

    const res = await approve(actors.root, { username: 'example.travels' }).expect(200);
    expect(res.body.data).toMatchObject({ status: 'ACTIVE', username: 'example.travels', activationEmailSent: true });
    expect(JSON.stringify(res.body)).not.toMatch(/token|password/i);
    expect((await PartnerInquiry.findOne()).status).toBe('APPROVED');
    expect(ctx.outbox.email.at(-1).text).toContain('example.travels');

    await setPassword().expect(200);
    const signedIn = await login('example.travels');
    expect(signedIn.body.data.user).toMatchObject({ city: 'Bengaluru', status: 'ACTIVE' });
  });

  it('needs partners:approve, which a normal admin lacks', async () => {
    await approve(actors.admin).expect(403);
    await reject(actors.admin).expect(403);
    expect((await Partner.findById(partnerId)).status).toBe('PENDING_APPROVAL');
  });

  it('happens once, even when requested concurrently', async () => {
    const results = await Promise.all([approve(), approve()]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await AuditLog.countDocuments({ action: 'PARTNER_APPROVED' })).toBe(1);
    await reject().expect(409);
  });

  it('rolls back completely when the chosen username is taken', async () => {
    const other = await Partner.findById(partnerId).lean();
    await Partner.create({
      ...other,
      _id: undefined,
      code: undefined,
      username: 'taken.name',
      email: 'z@example.com',
      mobile: '+919000000009',
    });
    const res = await approve(actors.root, { username: 'taken.name' }).expect(409);
    expect(res.body.error.details[0].field).toBe('username');
    expect((await Partner.findById(partnerId)).status).toBe('PENDING_APPROVAL');
    expect((await PartnerInquiry.findOne()).status).toBe('UNDER_REVIEW');
    expect(await AuditLog.countDocuments({ action: 'PARTNER_APPROVED' })).toBe(0);
  });

  it('succeeds without an email provider and says the link was not sent', async () => {
    const noMail = buildTestApp({ overrides: { email: null } });
    const res = await noMail.api().post(url('/approve')).set(actors.root).send({}).expect(200);
    expect(res.body.data.activationEmailSent).toBe(false);
    await ctx.api().post(url('/activation-link')).set(actors.root).send().expect(200);
    await setPassword().expect(200);
  });

  it('rejects, closing the inquiry', async () => {
    const res = await reject().expect(200);
    expect(res.body.data).toMatchObject({ status: 'REJECTED', statusReason: 'Not verified' });
    expect(await PartnerInquiry.findOne()).toMatchObject({ status: 'REJECTED', isOpen: false });
    await approve().expect(409);
    await setStatus('ACTIVE').expect(409);
  });
});

describe('managing a partner', () => {
  it('suspends with immediate sign-out, then reinstates', async () => {
    const session = await activate();
    await setStatus('SUSPENDED').expect(200);
    await partnerMe(session).expect(401);
    expect((await login('example.travels')).status).toBe(403);
    await setStatus('SUSPENDED').expect(409);
    await setStatus('ACTIVE').expect(200);
    expect((await login('example.travels')).status).toBe(200);
  });

  it('cannot use the status endpoint to approve a pending partner', async () => {
    await setStatus('ACTIVE').expect(409);
    await ctx.api().post(url('/activation-link')).set(actors.root).send().expect(409);
  });

  it('shows an admin only assigned partners', async () => {
    await ctx.api().get(url()).set(actors.admin).expect(200);
    await ctx.api().get(url()).set(actors.otherAdmin).expect(404);
    const list = await ctx.api().get('/api/v1/admin/partners').set(actors.otherAdmin).expect(200);
    expect(list.body.data).toHaveLength(0);
    // A filter cannot widen the scope.
    const forced = await ctx
      .api()
      .get(`/api/v1/admin/partners?assignedAdmin=${actors.adminAccount.id}&search=example`)
      .set(actors.otherAdmin)
      .expect(200);
    expect(forced.body.data).toHaveLength(0);
    await setStatus('SUSPENDED', actors.otherAdmin).expect(404);
    expect((await ctx.api().get('/api/v1/admin/partners').set(actors.root).expect(200)).body.meta.total).toBe(1);
  });

  it('reassigns with the right permission only', async () => {
    const assign = (auth, adminId) => ctx.api().patch(url('/assignment')).set(auth).send({ adminId });
    await assign(actors.admin, actors.otherAdminAccount.id).expect(403);
    await assign(actors.root, '0123456789abcdef01234567').expect(404);
    await assign(actors.root, actors.otherAdminAccount.id).expect(200);
    await ctx.api().get(url()).set(actors.otherAdmin).expect(200);
    await ctx.api().get(url()).set(actors.admin).expect(404);
  });

  it('stops another admin rejecting an inquiry under review', async () => {
    const inquiry = await PartnerInquiry.findOne();
    await ctx
      .api()
      .patch(`/api/v1/admin/partner-inquiries/${inquiry.id}/status`)
      .set(actors.otherAdmin)
      .send({ status: 'REJECTED', note: 'Not mine' })
      .expect(403);
  });

  it('updates details but protects the email address', async () => {
    const patch = (auth, body) => ctx.api().patch(url()).set(auth).send(body);
    await patch(actors.admin, { city: 'Mysuru' }).expect(200);
    await patch(actors.admin, { email: 'attacker@example.com' }).expect(403);
    await patch(actors.admin, { status: 'ACTIVE' }).expect(400);
    await patch(actors.admin, { username: 'new.name' }).expect(400);
    expect((await Partner.findById(partnerId)).email).toBe('asha@example.com');
  });

  it('changing the email signs out, kills old links and tells the old address', async () => {
    const session = await activate();
    await ctx.api().post(url('/activation-link')).set(actors.root).send().expect(200);
    const oldToken = linkToken();
    await ctx.api().patch(url()).set(actors.root).send({ email: 'new@example.com' }).expect(200);
    expect(ctx.outbox.email.at(-1).to).toBe('asha@example.com');
    await partnerMe(session).expect(401);
    await ctx
      .api()
      .post('/api/v1/b2b/auth/reset-password')
      .send({ token: oldToken, newPassword: 'another-pass-123' })
      .expect(400);
  });
});
