import mongoose from 'mongoose';
import { AppError } from '../../common/errors/app-error.js';
import { hmac, randomDigits, randomToken, safeEqual } from '../../common/utils/crypto.js';
import { OtpVerification } from './otp.model.js';

const OTP_LENGTH = 6;
const PURPOSE = 'B2C_LOGIN';
const RECORD_RETENTION_MS = 60 * 60 * 1000;

export function createOtpService({ env, logger, store, sms }) {
  const storeKey = (kind, phone) => `otp:${kind}:${phone}`;
  const digest = (requestId, otp) => hmac(env.OTP_HASH_SECRET, `${requestId}:${otp}`);

  const isDemo = (phone) => env.DEMO_MODE && env.DEMO_MOBILES.includes(phone);

  /** Per-number cooldown and hourly cap, shared by send and resend. */
  async function reserveSend(phone) {
    if (!sms && !isDemo(phone)) throw new AppError('SERVICE_UNAVAILABLE');
    const cooldown = storeKey('cooldown', phone);
    if (!(await store.setIfAbsent(cooldown, '1', env.OTP_RESEND_COOLDOWN_SECONDS))) {
      throw new AppError('OTP_COOLDOWN', { retryAfterSeconds: await store.ttl(cooldown) });
    }
    const hourly = storeKey('hourly', phone);
    const { count: sends } = await store.increment(hourly, 3600);
    if (sends > env.OTP_MAX_SENDS_PER_HOUR) {
      throw new AppError('OTP_LIMIT_REACHED', { retryAfterSeconds: await store.ttl(hourly) });
    }
  }

  async function deliver(phone, requestId, otp) {
    try {
      const minutes = Math.ceil(env.OTP_TTL_SECONDS / 60);
      // A demo number gets its code in the response, so nothing is sent.
      if (!isDemo(phone)) await sms.send({ to: phone, message: `Your TwoPay verification OTP is ${otp}. This OTP is valid for ${minutes} minutes. Please do not share this OTP with anyone. TwoPay will never ask you to disclose your OTP.`, templateId: env.SMS_OTP_TEMPLATE_ID });
    } catch (err) {
      logger.error({ err }, 'OTP delivery failed');
      await OtpVerification.updateOne({ requestId }, { invalidatedAt: new Date() });
      await store.del(storeKey('cooldown', phone));
      throw new AppError('SERVICE_UNAVAILABLE');
    }
    return {
      requestId,
      expiresInSeconds: env.OTP_TTL_SECONDS,
      resendAfterSeconds: env.OTP_RESEND_COOLDOWN_SECONDS,
      // OTP_DEV_MODE is possible only when NODE_ENV=development; env validation enforces this.
      ...((env.OTP_DEV_MODE && env.NODE_ENV === 'development') || isDemo(phone) ? { devOtp: otp } : {}),
    };
  }

  return {
    async send({ countryCode, mobile }, meta) {
      const phone = `${countryCode}${mobile}`;
      await reserveSend(phone);
      // Only the newest request for a number can be verified.
      await OtpVerification.updateMany(
        { phone, consumedAt: null, invalidatedAt: null },
        { invalidatedAt: new Date() },
      );
      const requestId = randomToken(24);
      const otp = randomDigits(OTP_LENGTH);
      await OtpVerification.create({
        requestId,
        phone,
        countryCode,
        mobile,
        purpose: PURPOSE,
        otpHash: digest(requestId, otp),
        expiresAt: new Date(Date.now() + env.OTP_TTL_SECONDS * 1000),
        termsAcceptedAt: new Date(),
        ip: meta.ip,
        purgeAt: new Date(Date.now() + RECORD_RETENTION_MS),
      });
      return deliver(phone, requestId, otp);
    },

    async resend({ requestId }) {
      const existing = await OtpVerification.findOne({ requestId, consumedAt: null, invalidatedAt: null });
      if (!existing) throw new AppError('INVALID_OTP');
      if (existing.resendCount >= env.OTP_MAX_RESENDS) throw new AppError('OTP_LIMIT_REACHED');
      await reserveSend(existing.phone);

      const otp = randomDigits(OTP_LENGTH);
      const updated = await OtpVerification.findOneAndUpdate(
        {
          requestId,
          consumedAt: null,
          invalidatedAt: null,
          resendCount: mongoose.trusted({ $lt: env.OTP_MAX_RESENDS }),
        },
        {
          $set: {
            otpHash: digest(requestId, otp),
            expiresAt: new Date(Date.now() + env.OTP_TTL_SECONDS * 1000),
            attempts: 0,
            purgeAt: new Date(Date.now() + RECORD_RETENTION_MS),
          },
          $inc: { resendCount: 1 },
        },
        { returnDocument: 'after' },
      );
      if (!updated) throw new AppError('INVALID_OTP');
      return deliver(updated.phone, requestId, otp);
    },

    /** Returns the verification record. Each OTP succeeds at most once. */
    async verify({ requestId, otp }) {
      // The attempt is counted before comparing, so parallel guesses cannot exceed the limit.
      const record = await OtpVerification.findOneAndUpdate(
        {
          requestId,
          consumedAt: null,
          invalidatedAt: null,
          attempts: mongoose.trusted({ $lt: env.OTP_MAX_ATTEMPTS }),
          expiresAt: mongoose.trusted({ $gt: new Date() }),
        },
        { $inc: { attempts: 1 } },
        { returnDocument: 'after' },
      ).select('+otpHash');

      if (!record) {
        const stale = await OtpVerification.findOne({ requestId, consumedAt: null, invalidatedAt: null });
        if (!stale) throw new AppError('INVALID_OTP');
        throw new AppError(stale.expiresAt <= new Date() ? 'OTP_EXPIRED' : 'OTP_ATTEMPTS_EXCEEDED');
      }
      if (!safeEqual(record.otpHash, digest(requestId, otp))) {
        throw new AppError(record.attempts >= env.OTP_MAX_ATTEMPTS ? 'OTP_ATTEMPTS_EXCEEDED' : 'INVALID_OTP');
      }
      const consumed = await OtpVerification.updateOne(
        { _id: record._id, consumedAt: null },
        { consumedAt: new Date() },
      );
      if (consumed.modifiedCount !== 1) throw new AppError('INVALID_OTP');
      return record;
    },
  };
}
