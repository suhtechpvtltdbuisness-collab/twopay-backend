import { AppError } from '../../common/errors/app-error.js';
import { sha256 } from '../../common/utils/crypto.js';

/**
 * Failed-login lockout, counted per submitted identifier whether or not an account exists,
 * so lockout cannot be used to discover which usernames are real.
 */
export function createLoginAttempts({ env, store }) {
  const key = (audience, identifier) => `lock:${audience}:${sha256(identifier)}`;
  const policy = (audience) =>
    audience === 'admin'
      ? { max: env.ADMIN_MAX_LOGIN_ATTEMPTS, seconds: env.ADMIN_LOCKOUT_MINUTES * 60 }
      : { max: env.MAX_LOGIN_ATTEMPTS, seconds: env.LOCKOUT_MINUTES * 60 };

  return {
    /** Counted before the password is checked, so parallel guesses cannot exceed the limit. */
    async register(audience, identifier) {
      const { max, seconds } = policy(audience);
      const name = key(audience, identifier);
      const { count } = await store.increment(name, seconds);
      // The lock lasts a full period from the last allowed attempt.
      if (count === max) await store.expire(name, seconds);
      if (count > max) {
        throw new AppError('ACCOUNT_LOCKED', { retryAfterSeconds: await store.ttl(name) });
      }
    },
    async clear(audience, identifier) {
      await store.del(key(audience, identifier));
    },
  };
}
