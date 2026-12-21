/*
 * Second step of admin login. Challenges live in the ephemeral store, apart from the customer
 * OTP records, so a code issued to one audience can never be used by the other.
 */
import { AppError } from '../../common/errors/app-error.js';
import { hmac, randomDigits, randomToken, safeEqual } from '../../common/utils/crypto.js';

export function createAdminOtpService({ env, logger, store, sms }) {
  const challengeKey = (requestId) => `admin-otp:${requestId}`;
  const latestKey = (adminId) => `admin-otp:latest:${adminId}`;
  const digest = (requestId, otp) => hmac(env.OTP_HASH_SECRET, `admin:${requestId}:${otp}`);
  // Only possible when NODE_ENV=development; env validation enforces this.
  const devMode = env.OTP_DEV_MODE && env.NODE_ENV === 'development';

  return {
    async send(admin) {
      const demo = env.DEMO_MODE && env.DEMO_ADMIN_EMAILS.includes(admin.email);
      const showCode = devMode || demo;
      // Outside development the code must really reach the administrator's phone.
      if (!showCode) {
        if (!sms) throw new AppError('SERVICE_UNAVAILABLE');
        if (!admin.mobile) {
          throw new AppError('FORBIDDEN', { message: 'No mobile number is set for this account' });
        }
        const hourly = `admin-otp:hourly:${admin.id}`;
        const { count } = await store.increment(hourly, 3600);
        if (count > env.OTP_MAX_SENDS_PER_HOUR) {
          throw new AppError('OTP_LIMIT_REACHED', { retryAfterSeconds: await store.ttl(hourly) });
        }
      }

      const requestId = randomToken(24);
      const otp = randomDigits(6);
      const challenge = JSON.stringify({ adminId: admin.id, otpHash: digest(requestId, otp) });
      await store.set(challengeKey(requestId), challenge, env.OTP_TTL_SECONDS);
      // Only the newest login of an account can be completed.
      await store.set(latestKey(admin.id), requestId, env.OTP_TTL_SECONDS);

      if (!demo && sms && admin.mobile) {
        try {
          const minutes = Math.ceil(env.OTP_TTL_SECONDS / 60);
          await sms.send({ to: admin.mobile, message: `Your TwoPay verification OTP is ${otp}. This OTP is valid for ${minutes} minutes. Please do not share this OTP with anyone. TwoPay will never ask you to disclose your OTP.`, templateId: env.SMS_OTP_TEMPLATE_ID });
        } catch (err) {
          logger.error({ err }, 'Admin OTP delivery failed');
          if (!devMode) throw new AppError('SERVICE_UNAVAILABLE');
        }
      }

      return {
        requestId,
        expiresInSeconds: env.OTP_TTL_SECONDS,
        maskedMobile: admin.mobile ? `******${admin.mobile.slice(-4)}` : null,
        ...(showCode ? { devOtp: otp } : {}),
      };
    },

    /** Returns the administrator id. Each code succeeds at most once. */
    async verify({ requestId, otp }) {
      const key = challengeKey(requestId);
      const stored = await store.get(key);
      if (!stored) throw new AppError('INVALID_OTP');
      const { adminId, otpHash } = JSON.parse(stored);
      if ((await store.get(latestKey(adminId))) !== requestId) throw new AppError('INVALID_OTP');

      // Counted before comparing, so parallel guesses cannot exceed the limit.
      const { count } = await store.increment(`${key}:tries`, env.OTP_TTL_SECONDS);
      const matches = count <= env.OTP_MAX_ATTEMPTS && safeEqual(otpHash, digest(requestId, otp));
      if (!matches) {
        if (count < env.OTP_MAX_ATTEMPTS) throw new AppError('INVALID_OTP');
        await store.del(key);
        throw new AppError('OTP_ATTEMPTS_EXCEEDED');
      }
      if (!(await store.take(key))) throw new AppError('INVALID_OTP');
      return adminId;
    },
  };
}
