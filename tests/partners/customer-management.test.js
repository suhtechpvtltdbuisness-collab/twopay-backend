import { AuditLog } from '../../src/modules/audit-logs/audit-log.model.js';
import {
  bearer,
  buildTestApp,
  clearCooldown,
  connectTestDependencies,
  customerLogin,
  disconnectTestDependencies,
  lastOtp,
  resetDatabase,
  sendOtp,
} from '../helpers/test-app.js';
import { createPartnerActors } from '../helpers/partner-fixtures.js';

beforeAll(connectTestDependencies);
afterAll(disconnectTestDependencies);

let ctx;
let actors;
let customer;
let id;
beforeEach(async () => {
  await resetDatabase();
  ctx = buildTestApp();
  actors = await createPartnerActors(ctx);
  const login = await customerLogin(ctx);
  customer = bearer(login);
  id = login.body.data.user.id;
});

const profile = (body) => ctx.api().patch('/api/v1/b2c/profile').set(customer).send(body);
const setStatus = (status, auth = actors.admin) =>
  ctx.api().patch(`/api/v1/admin/customers/${id}/status`).set(auth).send({ status, reason: 'Fraud check' });

describe('customer profile', () => {
  it('updates own name and email', async () => {
    const res = await profile({ firstName: 'Ravi', email: 'Ravi@Example.com' }).expect(200);
    expect(res.body.data).toMatchObject({ firstName: 'Ravi', email: 'ravi@example.com' });
  });

  it.each([{ status: 'ACTIVE' }, { mobile: '9000000000' }, { phone: '+919000000000' }, {}])(
    'refuses %j',
    async (body) => {
      await profile(body).expect(400);
    },
  );

  it('is not available to admin tokens', async () => {
    await ctx.api().patch('/api/v1/b2c/profile').set(actors.root).send({ firstName: 'X' }).expect(401);
  });
});

describe('customer management', () => {
  it('lists and reads customers', async () => {
    const list = await ctx.api().get('/api/v1/admin/customers?search=98765').set(actors.admin).expect(200);
    expect(list.body.meta.total).toBe(1);
    await ctx.api().get(`/api/v1/admin/customers/${id}`).set(actors.admin).expect(200);
    await ctx.api().get('/api/v1/admin/customers/0123456789abcdef01234567').set(actors.admin).expect(404);
    await ctx.api().get('/api/v1/admin/customers').set(actors.noAccess).expect(403);
    await ctx.api().get('/api/v1/admin/customers').set(customer).expect(401);
  });

  it('blocks with immediate sign-out and unblocks', async () => {
    await setStatus('BLOCKED').expect(200);
    await ctx.api().get('/api/v1/b2c/auth/me').set(customer).expect(401);
    await clearCooldown(ctx);
    const sent = await sendOtp(ctx).expect(200);
    await ctx
      .api()
      .post('/api/v1/b2c/auth/verify-otp')
      .send({ requestId: sent.body.data.requestId, otp: lastOtp(ctx) })
      .expect(403);
    await setStatus('BLOCKED').expect(409);
    await setStatus('ACTIVE').expect(200);
    expect(await AuditLog.countDocuments({ targetType: 'Customer' })).toBe(2);
  });
});
