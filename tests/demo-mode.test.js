import { Offer } from '../src/modules/offers/offer.model.js';
import {
  ADMIN_PASSWORD,
  adminPasswordStep,
  bearer,
  buildTestApp,
  connectTestDependencies,
  createAdmin,
  disconnectTestDependencies,
  resetDatabase,
  sendOtp,
} from './helpers/test-app.js';
import { testEnv } from './helpers/test-env.js';

beforeAll(connectTestDependencies);
afterAll(disconnectTestDependencies);

const demo = {
  NODE_ENV: 'production',
  DEMO_MODE: 'true',
  SUPPLIER_PROVIDER: 'mock',
  MONGODB_URI: 'mongodb://127.0.0.1:1/twopaydb_demo',
  DEMO_MOBILES: '9123456780',
  DEMO_ADMIN_EMAILS: 'demo.admin@example.com',
};
// No SMS provider, as on a real demo server.
const app = () => buildTestApp({ env: demo, overrides: { sms: null } });

beforeEach(resetDatabase);

describe('demo mode', () => {
  it('refuses a database that is not a demo database', () => {
    expect(() => testEnv({ ...demo, MONGODB_URI: 'mongodb://127.0.0.1:1/twopaydb' })).toThrow(/MONGODB_URI/);
  });

  it('keeps the mock supplier out of normal production', () => {
    expect(() => testEnv({ ...demo, DEMO_MODE: 'false' })).toThrow(/SUPPLIER_PROVIDER/);
  });

  it('shows the OTP to listed mobiles only', async () => {
    const ctx = app();
    const listed = await sendOtp(ctx, '9123456780').expect(200);
    expect(listed.body.data.devOtp).toMatch(/^\d{6}$/);
    await ctx
      .api()
      .post('/api/v1/b2c/auth/verify-otp')
      .send({ requestId: listed.body.data.requestId, otp: listed.body.data.devOtp })
      .expect(200);
    const other = await sendOtp(ctx, '9876543210').expect(503);
    expect(JSON.stringify(other.body)).not.toContain('devOtp');
  });

  it('shows the OTP to listed admins only', async () => {
    const ctx = app();
    await createAdmin({ email: 'demo.admin@example.com', role: 'ADMIN' });
    await createAdmin();
    const listed = await adminPasswordStep(ctx, 'demo.admin@example.com', ADMIN_PASSWORD);
    expect(listed.body.data.devOtp).toMatch(/^\d{6}$/);
    const other = await adminPasswordStep(ctx);
    expect(other.status).toBe(503);
  });

  it('completes a flight, a bus, a recharge and a bill with test payments', async () => {
    const ctx = app();
    const sent = await sendOtp(ctx, '9123456780').expect(200);
    const { requestId, devOtp: otp } = sent.body.data;
    const me = bearer(await ctx.api().post('/api/v1/b2c/auth/verify-otp').send({ requestId, otp }).expect(200));
    const get = async (path) => (await ctx.api().get(`/api/v1${path}`).set(me).expect(200)).body.data;
    const post = async (path, body = {}, status = 200) =>
      (await ctx.api().post(`/api/v1${path}`).set(me).send(body).expect(status)).body.data;
    const pay = async (order) => (await post(`/b2c/orders/${order.id}/test-confirm`)).status;
    const date = new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10);
    const contact = { mobile: '9123456780', email: 'demo@example.com' };
    const person = { name: 'Demo Person', age: 30, gender: 'MALE' };

    const [flight] = await get(`/b2c/flights/search?from=DEL&to=BOM&date=${date}`);
    const flightOrder = await post('/b2c/flights/bookings', { quoteId: flight.quoteId, travellers: [person], contact }, 201);
    // No gateway keys yet: the website falls back to the test payment on this answer.
    await post(`/b2c/orders/${flightOrder.id}/pay`, {}, 503);
    expect(await pay(flightOrder)).toBe('CONFIRMED');

    const [bus] = await get(`/b2c/buses/search?from=Delhi&to=Jaipur&date=${date}`);
    const busOrder = await post('/b2c/buses/bookings', {
      quoteId: bus.quoteId,
      boardingPoint: bus.boardingPoints[0],
      droppingPoint: bus.droppingPoints[0],
      passengers: [{ ...person, seat: 'L7' }],
      contact,
    }, 201);
    expect(await pay(busOrder)).toBe('CONFIRMED');

    await Offer.create({ code: 'TOPUP', title: 'Recharge off', service: 'RECHARGE', discountType: 'FLAT', value: 1000 });
    const params = [{ name: 'Mobile Number', value: '9123456780' }];
    const billerId = 'AIRT00000NAT01';
    const { validationId } = await post('/b2c/bills/validate', { billerId, params });
    const recharge = await post('/b2c/bills/orders', { upiId: 'payer@okaxis', validationId, planId: '1' }, 201);
    expect((await get(`/b2c/orders/${recharge.id}/offers`)).map((o) => o.code)).toEqual(['TOPUP']);
    await post(`/b2c/orders/${recharge.id}/apply-offer`, { code: 'TOPUP' });
    expect(await pay(recharge)).toBe('CONFIRMED');

    const categories = await get('/b2c/bills/categories');
    expect(categories.filter((c) => !c.billerCount)).toEqual([]);
    const bill = await post('/b2c/bills/fetch', { billerId: 'DJBW00000DEL01', consumerNumber: '102345678' });
    expect(await pay(await post('/b2c/bills/orders', { upiId: 'payer@okaxis', quoteId: bill.quoteId }, 201))).toBe('CONFIRMED');

    expect((await get('/b2c/orders?type=RECHARGE')).map((o) => o.id)).toEqual([recharge.id]);
    expect(await get(`/b2c/orders?type=RECHARGE&search=${recharge.reference}`)).toHaveLength(1);
  });

  it('serves mock data', async () => {
    await app().api().get('/api/v1/b2c/flights/airports').expect(200);
  });
});

describe('DEMO_ALLOW_SHARED_DB', () => {
  it('accepts a non-demo database when explicitly allowed', () => {
    expect(() => testEnv({ ...demo, MONGODB_URI: 'mongodb://127.0.0.1:1/twopaydb', DEMO_ALLOW_SHARED_DB: 'true' })).not.toThrow();
  });
});
