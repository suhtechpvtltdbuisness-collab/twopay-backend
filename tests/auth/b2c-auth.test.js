import { jest } from '@jest/globals';
import { Customer } from '../../src/modules/customers/customer.model.js';
import { OtpVerification } from '../../src/modules/otp/otp.model.js';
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
  wrongOtp,
} from '../helpers/test-app.js';

beforeAll(connectTestDependencies);
afterAll(disconnectTestDependencies);

let ctx;
beforeEach(async () => {
  await resetDatabase();
  ctx = buildTestApp();
});

const verify = (requestId, otp) => ctx.api().post('/api/v1/b2c/auth/verify-otp').send({ requestId, otp });
const resend = (requestId) => ctx.api().post('/api/v1/b2c/auth/resend-otp').send({ requestId });
const start = async () => (await sendOtp(ctx).expect(200)).body.data.requestId;

describe('sending an OTP', () => {
  it('never returns the OTP and stores only a keyed hash', async () => {
    const res = await sendOtp(ctx).expect(200);
    const otp = lastOtp(ctx);
    expect(ctx.outbox.sms[0].to).toBe('+919876543210');
    expect(res.body.data).toEqual({ requestId: expect.any(String), expiresInSeconds: 300, resendAfterSeconds: 30 });
    const record = await OtpVerification.findOne().select('+otpHash').lean();
    expect(record.otpHash).toMatch(/^[a-f0-9]{64}$/);
    expect(Object.values(record)).not.toContain(otp);
  });

  it('returns devOtp only in explicit development mode', async () => {
    const dev = buildTestApp({ env: { NODE_ENV: 'development', OTP_DEV_MODE: 'true', LOG_LEVEL: 'silent' } });
    const res = await sendOtp(dev, '9876500000').expect(200);
    expect(res.body.data.devOtp).toBe(lastOtp(dev));
  });

  it.each([
    [{ countryCode: '+91', mobile: '12345', acceptedTerms: true }, 'body.mobile'],
    [{ countryCode: '+1', mobile: '4155550100', acceptedTerms: true }, 'body.countryCode'],
    [{ countryCode: '+91', mobile: '9876543210' }, 'body.acceptedTerms'],
    [{ countryCode: '+91', mobile: '9876543210', acceptedTerms: false }, 'body.acceptedTerms'],
  ])('rejects %j', async (body, field) => {
    const res = await ctx.api().post('/api/v1/b2c/auth/send-otp').send(body).expect(400);
    expect(res.body.error.details.map((d) => d.field)).toContain(field);
    expect(ctx.outbox.sms).toHaveLength(0);
  });

  it('applies a cooldown with Retry-After', async () => {
    await start();
    const res = await sendOtp(ctx).expect(429);
    expect(res.body.error.code).toBe('OTP_COOLDOWN');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(ctx.outbox.sms).toHaveLength(1);
  });

  it('caps sends per number per hour', async () => {
    for (let i = 0; i < 5; i += 1) {
      await sendOtp(ctx).expect(200);
      await clearCooldown(ctx);
    }
    const res = await sendOtp(ctx).expect(429);
    expect(res.body.error.code).toBe('OTP_LIMIT_REACHED');
  });

  it('answers 503 without an SMS provider', async () => {
    const noSms = buildTestApp({ overrides: { sms: null } });
    await sendOtp(noSms).expect(503);
  });

  it('releases the cooldown when delivery fails', async () => {
    const send = jest.fn().mockRejectedValueOnce(new Error('gateway down')).mockResolvedValue();
    const flaky = buildTestApp({ overrides: { sms: { send } } });
    await sendOtp(flaky).expect(503);
    await sendOtp(flaky).expect(200);
  });
});

describe('verifying an OTP', () => {
  it('creates the customer once and recognises them afterwards', async () => {
    const first = await customerLogin(ctx);
    expect(first.body.data.isNewCustomer).toBe(true);
    expect(first.body.data.user).toMatchObject({ countryCode: '+91', mobile: '9876543210', status: 'ACTIVE' });
    await ctx.api().get('/api/v1/b2c/auth/me').set(bearer(first)).expect(200);

    await clearCooldown(ctx);
    const second = await customerLogin(ctx);
    expect(second.body.data.isNewCustomer).toBe(false);
    expect(second.body.data.user.id).toBe(first.body.data.user.id);
    expect(await Customer.countDocuments()).toBe(1);
    expect((await Customer.findOne()).termsAcceptedAt).toBeInstanceOf(Date);
  });

  it('rejects a wrong OTP and an unknown request', async () => {
    const requestId = await start();
    const res = await verify(requestId, wrongOtp(lastOtp(ctx))).expect(400);
    expect(res.body.error.code).toBe('INVALID_OTP');
    await verify('x'.repeat(32), '123456').expect(400);
    expect(await Customer.countDocuments()).toBe(0);
  });

  it('stops after 5 wrong attempts, even if the right OTP follows', async () => {
    const requestId = await start();
    const otp = lastOtp(ctx);
    for (let i = 0; i < 4; i += 1) await verify(requestId, wrongOtp(otp)).expect(400);
    await verify(requestId, wrongOtp(otp)).expect(429);
    const res = await verify(requestId, otp).expect(429);
    expect(res.body.error.code).toBe('OTP_ATTEMPTS_EXCEEDED');
  });

  it('rejects an expired OTP', async () => {
    const requestId = await start();
    await OtpVerification.collection.updateOne({}, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const res = await verify(requestId, lastOtp(ctx)).expect(400);
    expect(res.body.error.code).toBe('OTP_EXPIRED');
  });

  it('accepts an OTP only once, including concurrent requests', async () => {
    const requestId = await start();
    const otp = lastOtp(ctx);
    const results = await Promise.all([verify(requestId, otp), verify(requestId, otp), verify(requestId, otp)]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await Customer.countDocuments()).toBe(1);
    await verify(requestId, otp).expect(400);
  });

  it('honours only the newest request for a number', async () => {
    const oldId = await start();
    const oldOtp = lastOtp(ctx);
    await clearCooldown(ctx);
    await start();
    await verify(oldId, oldOtp).expect(400);
  });

  it('refuses a blocked customer', async () => {
    await customerLogin(ctx);
    await Customer.updateOne({}, { status: 'BLOCKED' });
    await clearCooldown(ctx);
    const requestId = await start();
    const res = await verify(requestId, lastOtp(ctx)).expect(403);
    expect(res.body.error.code).toBe('ACCOUNT_DISABLED');
  });
});

describe('resending an OTP', () => {
  it('respects the cooldown, then replaces the OTP', async () => {
    const requestId = await start();
    const oldOtp = lastOtp(ctx);
    expect((await resend(requestId).expect(429)).body.error.code).toBe('OTP_COOLDOWN');

    await clearCooldown(ctx);
    await resend(requestId).expect(200);
    const newOtp = lastOtp(ctx);
    if (newOtp !== oldOtp) await verify(requestId, oldOtp).expect(400);
    await verify(requestId, newOtp).expect(200);
  });

  it('limits resends per request', async () => {
    const lenient = buildTestApp({ env: { OTP_MAX_SENDS_PER_HOUR: '100' } });
    const requestId = (await sendOtp(lenient).expect(200)).body.data.requestId;
    const again = () => lenient.api().post('/api/v1/b2c/auth/resend-otp').send({ requestId });
    for (let i = 0; i < 3; i += 1) {
      await clearCooldown(lenient);
      await again().expect(200);
    }
    await clearCooldown(lenient);
    expect((await again().expect(429)).body.error.code).toBe('OTP_LIMIT_REACHED');
  });
});
