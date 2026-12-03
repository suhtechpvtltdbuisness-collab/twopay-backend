import {
  ADMIN_PASSWORD,
  adminPasswordStep,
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

  it('serves mock data', async () => {
    await app().api().get('/api/v1/b2c/flights/airports').expect(200);
  });
});
