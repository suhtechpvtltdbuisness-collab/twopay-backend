import { jwtVerify, SignJWT } from 'jose';
import { durationSeconds } from '../config/env.js';
import { AppError } from '../common/errors/app-error.js';
import { randomToken } from '../common/utils/crypto.js';

const ISSUER = 'twopay-api';
const ALGORITHM = 'HS256';
const key = (secret) => new TextEncoder().encode(secret);

export function createTokenService(env) {
  function sign(secret, { audience, userId, sessionId }, expiresAtSeconds) {
    return new SignJWT({ sid: String(sessionId) })
      .setProtectedHeader({ alg: ALGORITHM })
      .setIssuer(ISSUER)
      .setAudience(audience)
      .setSubject(String(userId))
      .setJti(randomToken(16))
      .setIssuedAt()
      .setExpirationTime(expiresAtSeconds)
      .sign(key(secret));
  }

  /** `audience` pins a token to one application: admin, b2b or b2c. */
  async function verify(secret, token, audience) {
    try {
      const { payload } = await jwtVerify(token, key(secret), {
        issuer: ISSUER,
        audience,
        algorithms: [ALGORITHM],
        requiredClaims: ['sub', 'sid', 'exp'],
      });
      return { userId: payload.sub, sessionId: payload.sid };
    } catch (error) {
      throw new AppError(error.code === 'ERR_JWT_EXPIRED' ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN');
    }
  }

  return {
    accessTtlSeconds: () => durationSeconds(env.JWT_ACCESS_EXPIRES_IN),
    signAccess(claims) {
      const expiresAt = Math.floor(Date.now() / 1000) + durationSeconds(env.JWT_ACCESS_EXPIRES_IN);
      return sign(env.JWT_ACCESS_SECRET, claims, expiresAt);
    },
    signRefresh: (claims, expiresAt) => sign(env.JWT_REFRESH_SECRET, claims, Math.floor(expiresAt / 1000)),
    verifyAccess: (token, audience) => verify(env.JWT_ACCESS_SECRET, token, audience),
    verifyRefresh: (token, audience) => verify(env.JWT_REFRESH_SECRET, token, audience),
  };
}
