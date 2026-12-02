import mongoose from 'mongoose';
import { AppError } from '../../common/errors/app-error.js';
import { safeEqual, sha256 } from '../../common/utils/crypto.js';
import { Session } from './session.model.js';

export function createSessionService({ tokens, audit }) {
  async function issue(session, refreshToken) {
    const accessToken = await tokens.signAccess({
      audience: session.audience,
      userId: session.userId,
      sessionId: session._id,
    });
    return {
      accessToken,
      refreshToken,
      expiresIn: tokens.accessTtlSeconds(),
      expiresAt: session.expiresAt,
      persistent: session.persistent,
    };
  }

  const signRefresh = (session) =>
    tokens.signRefresh(
      { audience: session.audience, userId: session.userId, sessionId: session._id },
      session.expiresAt.getTime(),
    );

  async function revoke(sessionId, reason) {
    await Session.updateOne({ _id: sessionId, revokedAt: null }, { revokedAt: new Date(), revokedReason: reason });
  }

  async function findActive({ audience, userId, sessionId }) {
    if (!mongoose.isValidObjectId(sessionId)) return null;
    const session = await Session.findOne({ _id: sessionId, audience, userId, revokedAt: null }).select('+tokenHash');
    return session && session.expiresAt > new Date() ? session : null;
  }

  return {
    revoke,
    findActive,

    async create({ audience, userId, ttlSeconds, persistent, meta }) {
      const session = new Session({
        audience,
        userId,
        persistent,
        expiresAt: new Date(Date.now() + ttlSeconds * 1000),
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      const refreshToken = await signRefresh(session);
      session.tokenHash = sha256(refreshToken);
      await session.save();
      return issue(session, refreshToken);
    },

    /**
     * Refresh token rotation: each token works once. Presenting an older token means two
     * parties hold copies, so the whole session is revoked.
     */
    async rotate({ audience, refreshToken, assertAccountActive, meta }) {
      const claims = await tokens.verifyRefresh(refreshToken, audience);
      const session = await findActive({ audience, ...claims });
      if (!session) throw new AppError('SESSION_REVOKED');
      await assertAccountActive(claims.userId);

      const presented = sha256(refreshToken);
      let rotated = null;
      if (safeEqual(session.tokenHash, presented)) {
        const next = await signRefresh(session);
        // The hash in the filter makes concurrent use of one token succeed only once.
        const updated = await Session.findOneAndUpdate(
          { _id: session._id, tokenHash: presented, revokedAt: null },
          { tokenHash: sha256(next), lastUsedAt: new Date() },
          { returnDocument: 'after' },
        );
        if (updated) rotated = await issue(updated, next);
      }
      if (rotated) return rotated;

      await revoke(session._id, 'TOKEN_REUSE');
      await audit.recordSafe({
        actorType: audience.toUpperCase(),
        actorId: session.userId,
        action: 'AUTH_REFRESH_TOKEN_REUSE',
        targetType: 'Session',
        targetId: session._id,
        ...meta,
      });
      throw new AppError('SESSION_REVOKED');
    },

    async revokeAll(audience, userId, reason, { session } = {}) {
      await Session.updateMany(
        { audience, userId, revokedAt: null },
        { revokedAt: new Date(), revokedReason: reason },
        { session },
      );
    },
  };
}
