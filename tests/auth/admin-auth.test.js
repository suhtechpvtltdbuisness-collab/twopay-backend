import { AuditLog } from '../../src/modules/audit-logs/audit-log.model.js';
import { Session } from '../../src/modules/auth/session.model.js';
import { Admin } from '../../src/modules/admins/admin.model.js';
import {
  ADMIN_PASSWORD,
  adminLogin,
  bearer,
  buildTestApp,
  connectTestDependencies,
  createAdmin,
  disconnectTestDependencies,
  resetDatabase,
} from '../helpers/test-app.js';

beforeAll(connectTestDependencies);
afterAll(disconnectTestDependencies);

let ctx;
beforeEach(async () => {
  await resetDatabase();
  ctx = buildTestApp();
  await createAdmin();
});

const me = (res) => ctx.api().get('/api/v1/admin/auth/me').set(bearer(res));
const refresh = (refreshToken) => ctx.api().post('/api/v1/admin/auth/refresh-token').send({ refreshToken });
const resetToken = () => /#token=([\w-]+)/.exec(ctx.outbox.email.at(-1).text)[1];

describe('admin login', () => {
  it('returns tokens and the profile without secrets', async () => {
    const res = await adminLogin(ctx).expect(200);
    expect(res.body.data).toMatchObject({ tokenType: 'Bearer', expiresIn: 900 });
    expect(res.body.data.user).toMatchObject({ email: 'root@example.com', role: 'SUPER_ADMIN', permissions: ['*'] });
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|argon2/);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('stores only hashes of the password and refresh token', async () => {
    const res = await adminLogin(ctx).expect(200);
    const admin = await Admin.findOne().select('+passwordHash');
    expect(admin.passwordHash).toMatch(/^\$argon2id\$/);
    const session = await Session.findOne().select('+tokenHash');
    expect(session.tokenHash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(session)).not.toContain(res.body.data.refreshToken);
  });

  it('answers wrong password and unknown account identically', async () => {
    const wrong = await adminLogin(ctx, 'root@example.com', 'nope').expect(401);
    const unknown = await adminLogin(ctx, 'ghost@example.com', 'nope').expect(401);
    expect(wrong.body).toEqual(unknown.body);
    expect(wrong.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('locks after 3 failures, even for the right password, and for unknown accounts alike', async () => {
    for (const email of ['root@example.com', 'ghost@example.com']) {
      for (let i = 0; i < 3; i += 1) await adminLogin(ctx, email, 'nope').expect(401);
      const locked = await adminLogin(ctx, email, ADMIN_PASSWORD).expect(423);
      expect(locked.body.error.code).toBe('ACCOUNT_LOCKED');
      expect(Number(locked.headers['retry-after'])).toBeGreaterThan(1700);
    }
  });

  it('does not let parallel guesses exceed the attempt limit', async () => {
    const results = await Promise.all(Array.from({ length: 10 }, () => adminLogin(ctx, 'root@example.com', 'nope')));
    expect(results.filter((r) => r.status === 401)).toHaveLength(3);
    expect(results.filter((r) => r.status === 423)).toHaveLength(7);
  });

  it('rejects a disabled admin', async () => {
    await createAdmin({ email: 'off@example.com', status: 'DISABLED' });
    const res = await adminLogin(ctx, 'off@example.com').expect(403);
    expect(res.body.error.code).toBe('ACCOUNT_DISABLED');
  });

  it('is rate limited per IP', async () => {
    const limited = buildTestApp({ env: { AUTH_RATE_LIMIT_MAX: '2' } });
    await adminLogin(limited).expect(200);
    await adminLogin(limited).expect(200);
    const res = await adminLogin(limited).expect(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
  });

  it('writes audit entries that cannot be altered', async () => {
    await adminLogin(ctx, 'root@example.com', 'nope').expect(401);
    await adminLogin(ctx).expect(200);
    const actions = (await AuditLog.find().sort({ createdAt: 1 })).map((log) => log.action);
    expect(actions).toEqual(['AUTH_LOGIN_FAILED', 'AUTH_LOGIN']);
    await expect(AuditLog.deleteMany({})).rejects.toThrow('immutable');
    await expect(AuditLog.updateOne({}, { action: 'X' })).rejects.toThrow('immutable');
  });
});

describe('admin access tokens and sessions', () => {
  it('requires a valid token', async () => {
    const missing = await ctx.api().get('/api/v1/admin/auth/me').expect(401);
    expect(missing.body.error.code).toBe('AUTH_REQUIRED');
    const forged = await ctx.api().get('/api/v1/admin/auth/me').set('Authorization', 'Bearer a.b.c').expect(401);
    expect(forged.body.error.code).toBe('INVALID_TOKEN');
  });

  it('expires access tokens', async () => {
    const short = buildTestApp({ env: { JWT_ACCESS_EXPIRES_IN: '1s' } });
    const login = await adminLogin(short).expect(200);
    await new Promise((resolve) => setTimeout(resolve, 2100));
    const res = await short.api().get('/api/v1/admin/auth/me').set(bearer(login)).expect(401);
    expect(res.body.error.code).toBe('TOKEN_EXPIRED');
  });

  it('does not accept a refresh token as an access token', async () => {
    const login = await adminLogin(ctx).expect(200);
    await ctx
      .api()
      .get('/api/v1/admin/auth/me')
      .set('Authorization', `Bearer ${login.body.data.refreshToken}`)
      .expect(401);
  });

  it('rotates refresh tokens and revokes the session when one is reused', async () => {
    const login = await adminLogin(ctx).expect(200);
    const first = await refresh(login.body.data.refreshToken).expect(200);
    expect(first.body.data.refreshToken).not.toBe(login.body.data.refreshToken);
    await me(first).expect(200);

    const reuse = await refresh(login.body.data.refreshToken).expect(401);
    expect(reuse.body.error.code).toBe('SESSION_REVOKED');
    // Both holders are cut off.
    await refresh(first.body.data.refreshToken).expect(401);
    await me(first).expect(401);
    expect(await AuditLog.countDocuments({ action: 'AUTH_REFRESH_TOKEN_REUSE' })).toBe(1);
  });

  it('lets one refresh token succeed at most once when used concurrently', async () => {
    const login = await adminLogin(ctx).expect(200);
    const token = login.body.data.refreshToken;
    const results = await Promise.all([refresh(token), refresh(token), refresh(token)]);
    expect(results.filter((r) => r.status === 200).length).toBeLessThanOrEqual(1);
    expect((await Session.findOne()).revokedReason).toBe('TOKEN_REUSE');
  });

  it('logs out immediately', async () => {
    const login = await adminLogin(ctx).expect(200);
    await ctx.api().post('/api/v1/admin/auth/logout').send({ refreshToken: login.body.data.refreshToken }).expect(200);
    const after = await me(login).expect(401);
    expect(after.body.error.code).toBe('SESSION_REVOKED');
    await refresh(login.body.data.refreshToken).expect(401);
  });

  it('can log out with only the access token, but not anonymously', async () => {
    const login = await adminLogin(ctx).expect(200);
    await ctx.api().post('/api/v1/admin/auth/logout').send({}).expect(401);
    await ctx.api().post('/api/v1/admin/auth/logout').set(bearer(login)).send({}).expect(200);
    await me(login).expect(401);
  });
});

describe('admin password reset', () => {
  const forgot = (email) => ctx.api().post('/api/v1/admin/auth/forgot-password').send({ email });
  const reset = (token, newPassword = 'a-brand-new-password-9') =>
    ctx.api().post('/api/v1/admin/auth/reset-password').send({ token, newPassword });

  it('answers the same for unknown accounts and sends nothing', async () => {
    const known = await forgot('root@example.com').expect(200);
    const unknown = await forgot('ghost@example.com').expect(200);
    expect(known.body).toEqual(unknown.body);
    expect(ctx.outbox.email).toHaveLength(1);
  });

  it('sends at most one reset email per account per minute', async () => {
    await forgot('root@example.com').expect(200);
    await forgot('root@example.com').expect(200);
    expect(ctx.outbox.email).toHaveLength(1);
  });

  it('changes the password once and ends existing sessions', async () => {
    const login = await adminLogin(ctx).expect(200);
    await forgot('root@example.com').expect(200);
    const token = resetToken();

    await reset(token).expect(200);
    await me(login).expect(401);
    await adminLogin(ctx).expect(401);
    await adminLogin(ctx, 'root@example.com', 'a-brand-new-password-9').expect(200);
    const again = await reset(token).expect(400);
    expect(again.body.error.code).toBe('INVALID_RESET_TOKEN');
  });

  it('rejects an expired token', async () => {
    await forgot('root@example.com').expect(200);
    await Admin.collection.updateOne({}, { $set: { passwordResetExpiresAt: new Date(Date.now() - 1000) } });
    await reset(resetToken()).expect(400);
  });

  it('enforces the admin password policy', async () => {
    const res = await reset('x'.repeat(43), 'short1').expect(400);
    expect(res.body.error.details[0].field).toBe('body.newPassword');
  });

  it('answers 503 when no email provider is configured', async () => {
    const noMail = buildTestApp({ overrides: { email: null } });
    await noMail.api().post('/api/v1/admin/auth/forgot-password').send({ email: 'root@example.com' }).expect(503);
  });
});
