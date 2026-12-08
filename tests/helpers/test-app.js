import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { createLogger } from '../../src/common/utils/logger.js';
import { createContainer } from '../../src/container.js';
import { connectMongo, disconnectMongo, ensureIndexes, pingMongo } from '../../src/database/mongo.js';
import { createStore } from '../../src/database/store.js';
import { Admin } from '../../src/modules/admins/admin.model.js';
import { Partner } from '../../src/modules/partners/partner.model.js';
import { Role } from '../../src/modules/roles/role.model.js';
import { apiRoutes } from '../../src/routes.js';
import { hashPassword } from '../../src/security/password.js';
import { seedAccessControl } from '../../src/seed/seed.js';
import { testEnv } from './test-env.js';

export const CAPTCHA_TEXT = 'AbC234';
export const ADMIN_PASSWORD = 'correct-horse-battery-1';
export const PARTNER_PASSWORD = 'partner-pass-123';

const baseEnv = testEnv();
const logger = createLogger(baseEnv);

export async function connectTestDependencies() {
  await connectMongo(baseEnv.MONGODB_URI, logger);
  await resetDatabase();
}

export async function disconnectTestDependencies() {
  await disconnectMongo();
}

/** Empties every collection (through the driver, so immutable models can be cleared too). */
export async function resetDatabase() {
  await ensureIndexes();
  for (const collection of await mongoose.connection.db.collections()) await collection.deleteMany({});
  await seedAccessControl();
}

/**
 * A real application with real MongoDB. Only the outbound edges are replaced:
 * SMS and email are captured, and the CAPTCHA text is fixed so tests can answer it.
 */
export function buildTestApp({ env: envOverrides = {}, overrides = {} } = {}) {
  const env = testEnv(envOverrides);
  const outbox = { sms: [], email: [] };
  // A separate key space per application keeps rate limit counters apart.
  const store = createStore(`${randomUUID()}:`);
  const container = createContainer({
    env,
    logger,
    store,
    overrides: {
      sms: { send: async (message) => outbox.sms.push(message) },
      email: { send: async (message) => outbox.email.push(message) },
      captchaGenerator: () => ({ text: CAPTCHA_TEXT, svg: '<svg xmlns="http://www.w3.org/2000/svg"/>' }),
      ...overrides,
    },
  });
  const routes = apiRoutes(container, { healthChecks: { mongodb: pingMongo } });
  const app = createApp({ env, logger, store, routes, guards: container.guards, payments: container.payments });
  return { app, env, store, container, outbox, api: () => request(app) };
}

export async function createAdmin({ email = 'root@example.com', role = 'SUPER_ADMIN', status = 'ACTIVE' } = {}) {
  const found = await Role.findOne({ name: role });
  return Admin.create({
    email,
    name: 'Test Admin',
    mobile: '+919800000009',
    role: found._id,
    status,
    passwordHash: await hashPassword(ADMIN_PASSWORD),
  });
}

export async function createPartner({ username = 'agency.one', status = 'ACTIVE', mobile = '+919800000001' } = {}) {
  const role = await Role.findOne({ name: 'B2B_PARTNER' });
  return Partner.create({
    username,
    agencyName: 'Agency One',
    businessType: 'TRAVEL',
    firstName: 'Asha',
    lastName: 'Rao',
    email: `${username}@example.com`,
    mobile,
    status,
    role: role._id,
    passwordHash: await hashPassword(PARTNER_PASSWORD),
  });
}

/** Both login steps. Resolves with the first failing response, or the signed-in one. */
export function adminLogin(ctx, email = 'root@example.com', password = ADMIN_PASSWORD) {
  const run = async () => {
    const first = await adminPasswordStep(ctx, email, password);
    if (first.status !== 200) return first;
    return ctx
      .api()
      .post('/api/v1/admin/auth/verify-otp')
      .send({ requestId: first.body.data.requestId, otp: lastOtp(ctx) });
  };
  const result = run();
  result.expect = (status) =>
    result.then((res) => {
      if (res.status !== status) throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
      return res;
    });
  return result;
}

export async function adminPasswordStep(ctx, email = 'root@example.com', password = ADMIN_PASSWORD, extra = {}) {
  const captcha = await ctx.api().get('/api/v1/admin/auth/captcha');
  if (captcha.status !== 200) return captcha;
  return ctx
    .api()
    .post('/api/v1/admin/auth/login')
    .send({ email, password, captchaId: captcha.body.data.captchaId, captchaAnswer: CAPTCHA_TEXT, ...extra });
}

export async function newCaptcha(ctx) {
  const res = await ctx.api().get('/api/v1/b2b/auth/captcha').expect(200);
  return res.body.data.captchaId;
}

export async function partnerLogin(ctx, extra = {}, { origin } = {}) {
  const req = ctx.api().post('/api/v1/b2b/auth/login');
  if (origin) req.set('Origin', origin);
  return req.send({
    username: 'agency.one',
    password: PARTNER_PASSWORD,
    captchaId: await newCaptcha(ctx),
    captchaAnswer: CAPTCHA_TEXT,
    ...extra,
  });
}

export const sendOtp = (ctx, mobile = '9876543210') =>
  ctx.api().post('/api/v1/b2c/auth/send-otp').send({ countryCode: '+91', mobile, acceptedTerms: true });

export const lastOtp = (ctx) => /\b(\d{6})\b/.exec(ctx.outbox.sms.at(-1).message)[1];

export const wrongOtp = (otp) => String((Number(otp) + 1) % 1_000_000).padStart(6, '0');

export const clearCooldown = (ctx, mobile = '9876543210') =>
  ctx.store.del(`otp:cooldown:+91${mobile}`);

export async function customerLogin(ctx, mobile = '9876543210') {
  const sent = await sendOtp(ctx, mobile).expect(200);
  return ctx
    .api()
    .post('/api/v1/b2c/auth/verify-otp')
    .send({ requestId: sent.body.data.requestId, otp: lastOtp(ctx) })
    .expect(200);
}

export const bearer = (res) => ({ Authorization: `Bearer ${res.body.data.accessToken}` });
