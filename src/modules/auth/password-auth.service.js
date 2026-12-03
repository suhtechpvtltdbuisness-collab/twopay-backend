import mongoose from 'mongoose';
import { durationSeconds } from '../../config/env.js';
import { AppError } from '../../common/errors/app-error.js';
import { randomToken, sha256 } from '../../common/utils/crypto.js';
import { hashPassword, verifyPassword } from '../../security/password.js';
import { ACCOUNT_TYPES, loadActiveAccount } from './accounts.js';

const IDENTIFIER_FIELD = { admin: 'email', b2b: 'username' };
const RESET_EMAIL_COOLDOWN_SECONDS = 60;

/** Login and password reset shared by the admin and B2B applications. */
export function createPasswordAuthService({ env, logger, store, sessions, attempts, audit, email }) {
  const resetUrl = (audience) => (audience === 'admin' ? env.ADMIN_PASSWORD_RESET_URL : env.B2B_PASSWORD_RESET_URL);

  function sessionPolicy(audience, rememberMe) {
    if (audience === 'admin') return { ttlSeconds: durationSeconds(env.ADMIN_SESSION_EXPIRES_IN), persistent: false };
    const ttl = rememberMe ? env.REMEMBER_ME_EXPIRES_IN : env.JWT_REFRESH_EXPIRES_IN;
    return { ttlSeconds: durationSeconds(ttl), persistent: rememberMe };
  }

  const service = {
    /** Checks the credentials only; no session is created. */
    async authenticate(audience, { identifier, password }, meta) {
      const { model } = ACCOUNT_TYPES[audience];
      const actorType = audience.toUpperCase();
      await attempts.register(audience, identifier);

      const found = await model.findOne({ [IDENTIFIER_FIELD[audience]]: identifier }).select('+passwordHash');
      const passwordOk = await verifyPassword(found?.passwordHash, password);
      if (!found || !passwordOk) {
        await audit.recordSafe({ actorType, actorId: found?._id, action: 'AUTH_LOGIN_FAILED', ...meta });
        throw new AppError('INVALID_CREDENTIALS');
      }
      // Status is revealed only to someone who knows the password.
      const account = await loadActiveAccount(audience, found.id);
      await attempts.clear(audience, identifier);
      return account;
    },

    async startSession(audience, account, { rememberMe = false } = {}, meta) {
      const { model } = ACCOUNT_TYPES[audience];
      const actorType = audience.toUpperCase();
      await model.updateOne({ _id: account._id }, { lastLoginAt: new Date() });

      const tokens = await sessions.create({
        audience,
        userId: account._id,
        meta,
        ...sessionPolicy(audience, rememberMe),
      });
      await audit.recordSafe({ actorType, actorId: account._id, action: 'AUTH_LOGIN', ...meta });
      return { account, tokens };
    },

    async login(audience, credentials, meta) {
      const account = await service.authenticate(audience, credentials, meta);
      return service.startSession(audience, account, credentials, meta);
    },

    /** Behaves identically whether or not the account exists. */
    async forgotPassword(audience, identifier, meta) {
      if (!email) throw new AppError('SERVICE_UNAVAILABLE');
      const { model } = ACCOUNT_TYPES[audience];
      const account = await model.findOne({ [IDENTIFIER_FIELD[audience]]: identifier, status: 'ACTIVE' });
      if (!account) return;
      // One email per account per minute, silently, so nobody's inbox can be flooded.
      const cooldown = `reset:${audience}:${account.id}`;
      if (!(await store.setIfAbsent(cooldown, '1', RESET_EMAIL_COOLDOWN_SECONDS))) return;

      const token = randomToken(32);
      await model.updateOne(
        { _id: account._id },
        {
          passwordResetHash: sha256(token),
          passwordResetExpiresAt: new Date(Date.now() + env.PASSWORD_RESET_TTL_MINUTES * 60_000),
        },
      );
      // The token goes in the URL fragment so it never reaches web server logs.
      // Not awaited: waiting for the mail server would make existing accounts easy to spot by timing.
      email
        .send({
          to: account.email,
          subject: 'Reset your password',
          text: `Reset your password within ${env.PASSWORD_RESET_TTL_MINUTES} minutes: ${resetUrl(audience)}#token=${token}`,
        })
        .catch((err) => logger.error({ err }, 'Password reset email failed'));
      await audit.recordSafe({
        actorType: audience.toUpperCase(),
        actorId: account._id,
        action: 'AUTH_PASSWORD_RESET_REQUESTED',
        ...meta,
      });
    },

    async resetPassword(audience, { token, newPassword }, meta) {
      const { model } = ACCOUNT_TYPES[audience];
      const passwordHash = await hashPassword(newPassword);
      // Matching and clearing the token in one operation makes it single use.
      const account = await model.findOneAndUpdate(
        {
          passwordResetHash: sha256(token),
          passwordResetExpiresAt: mongoose.trusted({ $gt: new Date() }),
          status: 'ACTIVE',
        },
        { $set: { passwordHash }, $unset: { passwordResetHash: 1, passwordResetExpiresAt: 1 } },
        { returnDocument: 'after' },
      );
      if (!account) throw new AppError('INVALID_RESET_TOKEN');

      await sessions.revokeAll(audience, account._id, 'PASSWORD_RESET');
      await attempts.clear(audience, account[IDENTIFIER_FIELD[audience]]);
      await audit.recordSafe({
        actorType: audience.toUpperCase(),
        actorId: account._id,
        action: 'AUTH_PASSWORD_RESET_COMPLETED',
        ...meta,
      });
    },
  };
  return service;
}
