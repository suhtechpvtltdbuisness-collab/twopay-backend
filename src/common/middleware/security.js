import cors from 'cors';
import { rateLimit } from 'express-rate-limit';
import { AppError } from '../errors/app-error.js';

export function corsMiddleware(env) {
  // The API's own origin is included so Swagger UI "Try it out" works.
  const allowed = new Set([...env.CORS_ALLOWED_ORIGINS, new URL(env.API_BASE_URL).origin]);
  return cors({
    origin(origin, callback) {
      // Non-browser clients send no Origin header.
      if (!origin || allowed.has(origin)) return callback(null, true);
      callback(new AppError('CORS_ORIGIN_DENIED'));
    },
    credentials: true,
    exposedHeaders: ['X-Request-Id', 'Retry-After', 'RateLimit', 'RateLimit-Policy'],
    maxAge: 600,
  });
}

/** express-rate-limit counters kept in the shared store. */
function rateLimitStore(store, prefix) {
  let windowSeconds;
  return {
    prefix,
    localKeys: false,
    init(options) {
      windowSeconds = options.windowMs / 1000;
    },
    async increment(key) {
      const { count, expiresAt } = await store.increment(`${prefix}${key}`, windowSeconds);
      return { totalHits: count, resetTime: expiresAt };
    },
    decrement: (key) => store.decrement(`${prefix}${key}`),
    resetKey: (key) => store.del(`${prefix}${key}`),
  };
}

/**
 * `failOpen` lets requests through if the store fails. Keep it false for authentication
 * and money routes.
 */
export function createRateLimiter(store, { name, windowSeconds, max, failOpen }) {
  return rateLimit({
    windowMs: windowSeconds * 1000,
    limit: max,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    passOnStoreError: failOpen,
    store: rateLimitStore(store, `rl:${name}:`),
    handler: (_req, _res, next) => next(new AppError('RATE_LIMITED')),
  });
}
