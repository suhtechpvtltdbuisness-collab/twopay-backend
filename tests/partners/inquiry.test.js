import { AuditLog } from '../../src/modules/audit-logs/audit-log.model.js';
import { PartnerInquiry } from '../../src/modules/partner-inquiries/inquiry.model.js';
import { Partner } from '../../src/modules/partners/partner.model.js';
import {
  buildTestApp,
  connectTestDependencies,
  createPartner,
  disconnectTestDependencies,
  resetDatabase,
} from '../helpers/test-app.js';
import { createPartnerActors, inquiryBody } from '../helpers/partner-fixtures.js';

beforeAll(connectTestDependencies);
afterAll(disconnectTestDependencies);

let ctx;
let actors;
beforeEach(async () => {
  await resetDatabase();
  ctx = buildTestApp();
  actors = await createPartnerActors(ctx);
});

const submit = (overrides) => ctx.api().post('/api/v1/b2b/partner-inquiries').send(inquiryBody(overrides));
const check = (referenceNumber, mobile) =>
  ctx.api().get('/api/v1/b2b/partner-inquiries/status').query({ referenceNumber, mobile });

describe('submitting an inquiry', () => {
  it('creates a pending inquiry and no account of any kind', async () => {
    const res = await submit().expect(201);
    expect(res.body.data).toMatchObject({ status: 'PENDING', referenceNumber: expect.stringMatching(/^INQ-/) });
    expect(Object.keys(res.body.data).sort()).toEqual(['referenceNumber', 'status', 'submittedAt', 'updatedAt']);
    expect(await Partner.countDocuments()).toBe(0);
    expect((await PartnerInquiry.findOne()).mobile).toBe('+919876501234');
  });

  it.each([
    [{ businessType: 'RETAIL' }, 'body.businessType'],
    [{ mobile: '12345' }, 'body.mobile'],
    [{ pincode: '000000' }, 'body.pincode'],
    [{ message: 'x'.repeat(201) }, 'body.message'],
    [{ email: 'not-an-email' }, 'body.email'],
    [{ agencyName: undefined }, 'body.agencyName'],
  ])('validates %j', async (overrides, field) => {
    const res = await submit(overrides).expect(400);
    expect(res.body.error.details.map((d) => d.field)).toContain(field);
  });

  it('accepts exactly 200 characters and a missing message', async () => {
    await submit({ message: 'x'.repeat(200) }).expect(201);
    await submit({ message: undefined, email: 'b@example.com', mobile: '9876500002' }).expect(201);
  });

  it('refuses an attempt to set the status or partner', async () => {
    await submit({ status: 'APPROVED' }).expect(400);
    await submit({ partner: '0123456789abcdef01234567' }).expect(400);
  });

  it('rejects a duplicate email or mobile without saying which', async () => {
    await submit().expect(201);
    const byEmail = await submit({ mobile: '9876500009' }).expect(409);
    const byMobile = await submit({ email: 'other@example.com' }).expect(409);
    expect(byEmail.body).toEqual(byMobile.body);
    expect(byEmail.body.error.details).toEqual([]);
  });

  it('refuses details that belong to an existing partner', async () => {
    await createPartner({ mobile: '+919876501234' });
    await submit().expect(409);
    await submit({ mobile: '9876500003', email: 'agency.one@example.com' }).expect(409);
    expect(await PartnerInquiry.countDocuments()).toBe(0);
  });

  it('allows only one of several simultaneous duplicates', async () => {
    const results = await Promise.all([submit(), submit(), submit()]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
  });

  it('is rate limited per hour', async () => {
    const limited = buildTestApp({ env: { INQUIRY_RATE_LIMIT_PER_HOUR: '1' } });
    const send = () => limited.api().post('/api/v1/b2b/partner-inquiries').send(inquiryBody());
    await send().expect(201);
    const res = await send().expect(429);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(60);
  });
});

describe('checking status', () => {
  it('needs both the reference and the matching mobile', async () => {
    const { referenceNumber } = (await submit().expect(201)).body.data;
    const ok = await check(referenceNumber.toLowerCase(), '9876501234').expect(200);
    expect(ok.body.data.status).toBe('PENDING');
    expect(JSON.stringify(ok.body)).not.toContain('Example Travels');
    await check(referenceNumber, '9876500000').expect(404);
    await check('INQ-2222222222', '9876501234').expect(404);
    await ctx.api().get('/api/v1/b2b/partner-inquiries/status').query({ referenceNumber }).expect(400);
  });
});

describe('reviewing inquiries', () => {
  let id;
  beforeEach(async () => {
    await submit().expect(201);
    id = (await PartnerInquiry.findOne()).id;
  });

  const setStatus = (body, auth = actors.admin) =>
    ctx.api().patch(`/api/v1/admin/partner-inquiries/${id}/status`).set(auth).send(body);

  it('lists, searches and reads inquiries', async () => {
    const list = await ctx
      .api()
      .get('/api/v1/admin/partner-inquiries?search=example&status=PENDING&businessType=TRAVEL')
      .set(actors.admin)
      .expect(200);
    expect(list.body.meta.total).toBe(1);
    const one = await ctx.api().get(`/api/v1/admin/partner-inquiries/${id}`).set(actors.admin).expect(200);
    expect(one.body.data).toMatchObject({ agencyName: 'Example Travels', partnerId: null });
  });

  it('creates a partner awaiting approval when review starts', async () => {
    const res = await setStatus({ status: 'UNDER_REVIEW' }).expect(200);
    const partner = await Partner.findById(res.body.data.partnerId).select('+passwordHash');
    expect(partner).toMatchObject({ status: 'PENDING_APPROVAL', agencyName: 'Example Travels' });
    expect(partner.passwordHash).toBeUndefined();
    expect(String(partner.assignedAdmin)).toBe(actors.adminAccount.id);
    expect(ctx.outbox.email).toHaveLength(0);
    expect(await AuditLog.countDocuments({ action: 'PARTNER_INQUIRY_STATUS_CHANGED' })).toBe(1);
  });

  it('cannot be used to approve', async () => {
    await setStatus({ status: 'APPROVED' }).expect(409);
    await setStatus({ status: 'UNDER_REVIEW' }).expect(200);
    const res = await setStatus({ status: 'APPROVED' }).expect(409);
    expect(res.body.error.code).toBe('INVALID_STATUS_TRANSITION');
    expect((await Partner.findOne()).status).toBe('PENDING_APPROVAL');
  });

  it('rejects with a note, notifies, and closes for good', async () => {
    await setStatus({ status: 'REJECTED' }).expect(400);
    await setStatus({ status: 'REJECTED', note: 'Incomplete details' }).expect(200);
    expect(ctx.outbox.email.at(-1).to).toBe('asha@example.com');
    expect(ctx.outbox.email.at(-1).text).not.toContain('Incomplete details');
    await setStatus({ status: 'UNDER_REVIEW' }).expect(409);
    expect(await Partner.countDocuments()).toBe(0);
  });

  it('lets a rejected applicant apply again and reuses their partner record', async () => {
    await setStatus({ status: 'UNDER_REVIEW' }).expect(200);
    await setStatus({ status: 'REJECTED', note: 'Try again later' }).expect(200);
    await submit({ agencyName: 'Example Travels Two' }).expect(201);
    id = (await PartnerInquiry.findOne({ status: 'PENDING' })).id;
    await setStatus({ status: 'UNDER_REVIEW' }).expect(200);
    expect(await Partner.countDocuments()).toBe(1);
    expect(await Partner.findOne()).toMatchObject({ status: 'PENDING_APPROVAL', agencyName: 'Example Travels Two' });
  });

  it('creates one partner when review is started twice at once', async () => {
    const results = await Promise.all([setStatus({ status: 'UNDER_REVIEW' }), setStatus({ status: 'UNDER_REVIEW' })]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await Partner.countDocuments()).toBe(1);
  });

  it('requires the right permission and audience', async () => {
    await setStatus({ status: 'UNDER_REVIEW' }, actors.noAccess).expect(403);
    await setStatus({ status: 'UNDER_REVIEW' }, {}).expect(401);
    await ctx.api().get('/api/v1/admin/partner-inquiries').set(actors.noAccess).expect(403);
  });
});
