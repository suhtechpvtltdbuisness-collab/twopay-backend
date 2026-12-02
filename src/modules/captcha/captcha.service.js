import svgCaptcha from 'svg-captcha';
import { AppError } from '../../common/errors/app-error.js';
import { hmac, randomToken, safeEqual } from '../../common/utils/crypto.js';

const MAX_PRECHECKS = 3;

export function generateCaptcha() {
  const { text, data } = svgCaptcha.create({ size: 6, noise: 3, ignoreChars: '0oO1iIl', background: '#f2f2f2' });
  return { text, svg: data };
}

export function createCaptchaService({ env, store, generator = generateCaptcha }) {
  const key = (id) => `captcha:${id}`;
  const digest = (id, answer) => hmac(env.OTP_HASH_SECRET, `captcha:${id}:${answer.trim().toLowerCase()}`);

  return {
    async create() {
      const captchaId = randomToken(16);
      const { text, svg } = generator();
      await store.set(key(captchaId), digest(captchaId, text), env.CAPTCHA_TTL_SECONDS);
      return {
        captchaId,
        image: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`,
        expiresInSeconds: env.CAPTCHA_TTL_SECONDS,
      };
    },

    /**
     * Optional UI pre-check. It does not use up the CAPTCHA and grants nothing: the login
     * request is verified again. Wrong answers are limited so it cannot be brute forced.
     */
    async precheck(captchaId, answer) {
      const stored = await store.get(key(captchaId));
      if (stored && safeEqual(stored, digest(captchaId, answer))) return;
      if (stored) {
        const counter = `${key(captchaId)}:tries`;
        const { count: tries } = await store.increment(counter, env.CAPTCHA_TTL_SECONDS);
        if (tries >= MAX_PRECHECKS) await store.del(key(captchaId));
      }
      throw new AppError('INVALID_CAPTCHA');
    },

    /** Single use: the CAPTCHA is removed whether or not the answer is right. */
    async consume(captchaId, answer) {
      const stored = await store.take(key(captchaId));
      if (!stored || !safeEqual(stored, digest(captchaId, answer))) throw new AppError('INVALID_CAPTCHA');
    },
  };
}
