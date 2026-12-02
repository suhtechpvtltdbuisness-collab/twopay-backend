import { generateCaptcha } from '../../src/modules/captcha/captcha.service.js';
import {
  bearer,
  buildTestApp,
  CAPTCHA_TEXT,
  connectTestDependencies,
  createPartner,
  disconnectTestDependencies,
  newCaptcha,
  PARTNER_PASSWORD,
  partnerLogin,
  resetDatabase,
} from '../helpers/test-app.js';

beforeAll(connectTestDependencies);
afterAll(disconnectTestDependencies);

let ctx;
beforeEach(async () => {
  await resetDatabase();
  ctx = buildTestApp();
  await createPartner();
});

const ORIGIN = 'http://allowed.test';
const verifyCaptcha = (captchaId, captchaAnswer) =>
  ctx.api().post('/api/v1/b2b/auth/captcha/verify').send({ captchaId, captchaAnswer });
const login = (body) =>
  ctx
    .api()
    .post('/api/v1/b2b/auth/login')
    .send({ username: 'agency.one', password: PARTNER_PASSWORD, captchaAnswer: CAPTCHA_TEXT, ...body });
const cookieOf = (res) => res.headers['set-cookie'].find((c) => c.startsWith('rt_b2b='));

describe('CAPTCHA', () => {
  it('generates an image whose answer is not readable as text', () => {
    const { text, svg } = generateCaptcha();
    expect(text).toHaveLength(6);
    expect(svg).toContain('<path');
    expect(svg).not.toContain('<text');
  });

  it('returns a data URI and never the answer', async () => {
    const res = await ctx.api().get('/api/v1/b2b/auth/captcha').expect(200);
    expect(res.body.data.image).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(JSON.stringify(res.body)).not.toContain(CAPTCHA_TEXT);
  });

  it('accepts the answer once, ignoring case', async () => {
    const captchaId = await newCaptcha(ctx);
    await login({ captchaId, captchaAnswer: CAPTCHA_TEXT.toLowerCase() }).expect(200);
    const replay = await login({ captchaId }).expect(400);
    expect(replay.body.error.code).toBe('INVALID_CAPTCHA');
  });

  it('is used up by a wrong answer', async () => {
    const captchaId = await newCaptcha(ctx);
    await login({ captchaId, captchaAnswer: 'zzzzzz' }).expect(400);
    await login({ captchaId }).expect(400);
  });

  it('can be pre-checked without being used up', async () => {
    const captchaId = await newCaptcha(ctx);
    await verifyCaptcha(captchaId, CAPTCHA_TEXT).expect(200);
    await login({ captchaId }).expect(200);
  });

  it('is discarded after 3 wrong pre-checks', async () => {
    const captchaId = await newCaptcha(ctx);
    for (let i = 0; i < 3; i += 1) await verifyCaptcha(captchaId, 'wrong1').expect(400);
    await verifyCaptcha(captchaId, CAPTCHA_TEXT).expect(400);
  });

  it('cannot be skipped by claiming it was verified', async () => {
    const res = await ctx
      .api()
      .post('/api/v1/b2b/auth/login')
      .send({ username: 'agency.one', password: PARTNER_PASSWORD, captchaVerified: true })
      .expect(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('partner login', () => {
  it('signs in and returns the profile', async () => {
    const res = await partnerLogin(ctx);
    expect(res.status).toBe(200);
    expect(res.body.data.user).toMatchObject({ username: 'agency.one', role: 'B2B_PARTNER' });
    await ctx.api().get('/api/v1/b2b/auth/me').set(bearer(res)).expect(200);
  });

  it.each(['PENDING_APPROVAL', 'SUSPENDED', 'REJECTED'])('refuses a %s partner', async (status) => {
    await createPartner({ username: 'agency.two', status, mobile: '+919800000002' });
    const res = await partnerLogin(ctx, { username: 'agency.two' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('ACCOUNT_DISABLED');
  });

  it('does not reveal status to someone with a wrong password', async () => {
    await createPartner({ username: 'agency.two', status: 'SUSPENDED', mobile: '+919800000002' });
    const res = await partnerLogin(ctx, { username: 'agency.two', password: 'wrong' });
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('locks after 5 failures', async () => {
    for (let i = 0; i < 5; i += 1) expect((await partnerLogin(ctx, { password: 'wrong' })).status).toBe(401);
    expect((await partnerLogin(ctx)).status).toBe(423);
  });

  it('rejects operator injection in the username', async () => {
    const res = await login({ username: { $ne: null }, captchaId: await newCaptcha(ctx) }).expect(400);
    expect(res.body.error.code).toBe('UNSAFE_INPUT');
  });
});

describe('refresh token delivery to browsers', () => {
  it('uses an httpOnly SameSite cookie and keeps the token out of the body', async () => {
    const res = await partnerLogin(ctx, {}, { origin: ORIGIN });
    expect(res.body.data.refreshToken).toBeUndefined();
    const cookie = cookieOf(res);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(cookie).toMatch(/Path=\/api\/v1\/b2b\/auth/);
    // No "remember me": the browser drops the cookie when it closes.
    expect(cookie).not.toMatch(/Expires=/);
  });

  it('persists the cookie for "remember me"', async () => {
    const res = await partnerLogin(ctx, { rememberMe: true }, { origin: ORIGIN });
    const expires = new Date(/Expires=([^;]+)/.exec(cookieOf(res))[1]);
    expect(expires.getTime() - Date.now()).toBeGreaterThan(29 * 86_400_000);
  });

  it('refreshes from the cookie and answers only with a cookie', async () => {
    const first = await partnerLogin(ctx, {}, { origin: ORIGIN });
    const res = await ctx
      .api()
      .post('/api/v1/b2b/auth/refresh-token')
      .set('Origin', ORIGIN)
      .set('Cookie', cookieOf(first).split(';')[0])
      .send({})
      .expect(200);
    expect(res.body.data.refreshToken).toBeUndefined();
    expect(cookieOf(res)).toBeDefined();
  });

  it('refuses a cookie request from an origin that is not allowed', async () => {
    const first = await partnerLogin(ctx, {}, { origin: ORIGIN });
    await ctx
      .api()
      .post('/api/v1/b2b/auth/refresh-token')
      .set('Origin', 'http://evil.test')
      .set('Cookie', cookieOf(first).split(';')[0])
      .send({})
      .expect(403);
  });

  it('clears the cookie on logout', async () => {
    const first = await partnerLogin(ctx, {}, { origin: ORIGIN });
    const res = await ctx
      .api()
      .post('/api/v1/b2b/auth/logout')
      .set('Origin', ORIGIN)
      .set('Cookie', cookieOf(first).split(';')[0])
      .send({})
      .expect(200);
    expect(cookieOf(res)).toMatch(/rt_b2b=;/);
  });
});

describe('partner password reset', () => {
  const forgot = async (username) =>
    ctx
      .api()
      .post('/api/v1/b2b/auth/forgot-password')
      .send({ username, captchaId: await newCaptcha(ctx), captchaAnswer: CAPTCHA_TEXT });

  it('requires a CAPTCHA', async () => {
    await ctx.api().post('/api/v1/b2b/auth/forgot-password').send({ username: 'agency.one' }).expect(400);
    expect(ctx.outbox.email).toHaveLength(0);
  });

  it('resets the password and clears a lockout', async () => {
    for (let i = 0; i < 5; i += 1) await partnerLogin(ctx, { password: 'wrong' });
    expect((await forgot('agency.one')).status).toBe(200);
    const token = /#token=([\w-]+)/.exec(ctx.outbox.email[0].text)[1];
    await ctx
      .api()
      .post('/api/v1/b2b/auth/reset-password')
      .send({ token, newPassword: 'fresh-password-42' })
      .expect(200);
    expect((await partnerLogin(ctx, { password: 'fresh-password-42' })).status).toBe(200);
  });

  it('answers the same for an unknown username', async () => {
    expect((await forgot('nobody.here')).body).toEqual((await forgot('agency.one')).body);
    expect(ctx.outbox.email).toHaveLength(1);
  });
});
