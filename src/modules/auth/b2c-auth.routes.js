import { z } from 'zod';
import { defineRoute } from '../../docs/route.js';
import { requestMeta } from '../audit-logs/audit.service.js';
import { customerProfile, serialize } from './serializers.js';
import { sessionRoutes } from './session.routes.js';
import { tokenData } from './token-delivery.js';

const TAG = 'B2C Auth';

const otpIssued = z.object({
  requestId: z.string(),
  expiresInSeconds: z.number().int(),
  resendAfterSeconds: z.number().int(),
  devOtp: z.string().optional(),
});

const requestId = z.string().min(20).max(64);

function phoneSchema(env) {
  return z
    .strictObject({
      countryCode: z.string().regex(/^\+\d{1,3}$/, 'must look like +91'),
      mobile: z.string().regex(/^\d{6,14}$/, 'must contain digits only'),
      acceptedTerms: z.literal(true, { error: 'Terms and Privacy Policy must be accepted' }),
    })
    .superRefine((value, ctx) => {
      const issue = (path, message) => ctx.addIssue({ code: 'custom', path: [path], message });
      // `env` is read here, at request time, so documentation can be generated without it.
      if (env.ALLOWED_COUNTRY_CODES && !env.ALLOWED_COUNTRY_CODES.includes(value.countryCode)) {
        issue('countryCode', 'is not supported');
      }
      if (value.countryCode === '+91' && !/^[6-9]\d{9}$/.test(value.mobile)) {
        issue('mobile', 'must be a 10 digit Indian mobile number');
      }
    });
}

export function b2cAuthRoutes(container) {
  const { env, otp, customerAuth, delivery, limit } = container;

  return [
    defineRoute({
      method: 'post',
      path: '/b2c/auth/send-otp',
      tag: TAG,
      summary: `${TAG}: send OTP`,
      description:
        'The "Continue" button. Show the Terms and Privacy links beside it and send `acceptedTerms: true`. The response is the same for new and existing numbers. For "change mobile number", simply call this again. `devOtp` appears only on a development server with OTP_DEV_MODE.',
      request: { body: phoneSchema(env) },
      example: { countryCode: '+91', mobile: '9876543210', acceptedTerms: true },
      success: { message: 'OTP sent', data: otpIssued },
      errors: ['OTP_COOLDOWN', 'OTP_LIMIT_REACHED', 'SERVICE_UNAVAILABLE'],
      middleware: [limit('b2c-send-otp')],
      handler: async ({ body, req }) => ({ data: await otp.send(body, requestMeta(req)) }),
    }),

    defineRoute({
      method: 'post',
      path: '/b2c/auth/resend-otp',
      tag: TAG,
      summary: `${TAG}: resend OTP`,
      description:
        'Keeps the same `requestId` and replaces the OTP. Disable the button for `resendAfterSeconds` after each send.',
      request: { body: z.strictObject({ requestId }) },
      example: { requestId: '{{b2cRequestId}}' },
      success: { message: 'OTP sent', data: otpIssued },
      errors: ['INVALID_OTP', 'OTP_COOLDOWN', 'OTP_LIMIT_REACHED', 'SERVICE_UNAVAILABLE'],
      middleware: [limit('b2c-resend-otp')],
      handler: async ({ body }) => ({ data: await otp.resend(body) }),
    }),

    defineRoute({
      method: 'post',
      path: '/b2c/auth/verify-otp',
      tag: TAG,
      summary: `${TAG}: verify OTP and sign in`,
      description:
        'Creates the customer account on first success; `isNewCustomer` tells you to show onboarding. Each OTP works once.',
      request: {
        body: z.strictObject({ requestId, otp: z.string().regex(/^\d{6}$/, 'must be 6 digits') }),
      },
      example: { requestId: '{{b2cRequestId}}', otp: '123456' },
      success: {
        message: 'Logged in',
        data: tokenData.extend({ isNewCustomer: z.boolean(), user: customerProfile }),
      },
      errors: ['INVALID_OTP', 'OTP_EXPIRED', 'OTP_ATTEMPTS_EXCEEDED', 'ACCOUNT_DISABLED'],
      middleware: [limit('b2c-verify-otp')],
      handler: async ({ body, req, res }) => {
        const { customer, tokens, isNewCustomer } = await customerAuth.verifyAndSignIn(body, requestMeta(req));
        const issued = delivery.deliver(res, 'b2c', tokens, delivery.modeForLogin(req));
        return { data: { ...issued, isNewCustomer, user: serialize.b2c(customer) } };
      },
    }),

    ...sessionRoutes(container, { audience: 'b2c', tag: TAG, profile: customerProfile }),
  ];
}
