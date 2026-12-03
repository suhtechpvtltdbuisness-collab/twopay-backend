import { z } from 'zod';
import { adminPassword, email, submittedPassword } from '../../common/validators/fields.js';
import { defineRoute } from '../../docs/route.js';
import { requestMeta } from '../audit-logs/audit.service.js';
import { loadActiveAccount } from './accounts.js';
import { passwordRoutes } from './password.routes.js';
import { adminProfile, serialize } from './serializers.js';
import { sessionRoutes } from './session.routes.js';
import { tokenData } from './token-delivery.js';

const TAG = 'Admin Auth';
const captchaFields = {
  captchaId: z.string().min(10).max(64),
  captchaAnswer: z.string().trim().min(1).max(12),
};
const captchaExample = { captchaId: '{{adminCaptchaId}}', captchaAnswer: 'type-the-answer' };
const otpChallenge = z.object({
  requestId: z.string(),
  expiresInSeconds: z.number().int(),
  maskedMobile: z.string().nullable(),
  devOtp: z.string().optional(),
});

export function adminAuthRoutes(container) {
  const { captcha, adminOtp, passwordAuth, delivery, limit } = container;

  return [
    defineRoute({
      method: 'get',
      path: '/admin/auth/captcha',
      tag: TAG,
      summary: `${TAG}: new CAPTCHA`,
      description:
        'Put `image` directly in an `<img src>`. Keep `captchaId` and submit it with the answer. Call again for the refresh button. Answers are not case sensitive.',
      success: { data: z.object({ captchaId: z.string(), image: z.string(), expiresInSeconds: z.number().int() }) },
      middleware: [limit('admin-captcha', 3)],
      handler: async () => ({ data: await captcha.create() }),
    }),

    defineRoute({
      method: 'post',
      path: '/admin/auth/captcha/verify',
      tag: TAG,
      summary: `${TAG}: pre-check a CAPTCHA`,
      description: 'Optional, for inline form feedback. Login checks the CAPTCHA again.',
      request: { body: z.strictObject(captchaFields) },
      example: captchaExample,
      success: { data: z.object({ valid: z.literal(true) }) },
      errors: ['INVALID_CAPTCHA'],
      middleware: [limit('admin-captcha-verify', 3)],
      handler: async ({ body }) => {
        await captcha.precheck(body.captchaId, body.captchaAnswer);
        return { data: { valid: true } };
      },
    }),

    defineRoute({
      method: 'post',
      path: '/admin/auth/login',
      tag: TAG,
      summary: `${TAG}: login`,
      description:
        'Step 1 of 2. Returns no tokens: an OTP goes to the administrator\'s mobile, and `verify-otp` completes the sign in. A CAPTCHA works for one attempt. For "resend OTP", load a new CAPTCHA and call this again. `devOtp` appears only on a development server with OTP_DEV_MODE.',
      request: { body: z.strictObject({ email, password: submittedPassword, ...captchaFields }) },
      example: { email: 'admin@example.com', password: 'your-password', ...captchaExample },
      success: { message: 'OTP sent', data: otpChallenge },
      errors: [
        'INVALID_CAPTCHA',
        'INVALID_CREDENTIALS',
        'ACCOUNT_LOCKED',
        'ACCOUNT_DISABLED',
        'OTP_LIMIT_REACHED',
        'FORBIDDEN',
        'SERVICE_UNAVAILABLE',
      ],
      middleware: [limit('admin-login')],
      handler: async ({ body, req }) => {
        await captcha.consume(body.captchaId, body.captchaAnswer);
        const account = await passwordAuth.authenticate(
          'admin',
          { identifier: body.email, password: body.password },
          requestMeta(req),
        );
        return { data: await adminOtp.send(account) };
      },
    }),

    defineRoute({
      method: 'post',
      path: '/admin/auth/verify-otp',
      tag: TAG,
      summary: `${TAG}: verify OTP and sign in`,
      description:
        'Step 2 of 2. Admin accounts lock after fewer failures than partner accounts. Sessions are short, have no "remember me", and the cookie is dropped when the browser closes.',
      request: {
        body: z.strictObject({
          requestId: z.string().min(20).max(64),
          otp: z.string().regex(/^\d{6}$/, 'must be 6 digits'),
        }),
      },
      example: { requestId: '{{adminRequestId}}', otp: '123456' },
      success: { message: 'Logged in', data: tokenData.extend({ user: adminProfile }) },
      errors: ['INVALID_OTP', 'OTP_ATTEMPTS_EXCEEDED', 'ACCOUNT_DISABLED'],
      middleware: [limit('admin-verify-otp')],
      handler: async ({ body, req, res }) => {
        const account = await loadActiveAccount('admin', await adminOtp.verify(body));
        const { tokens } = await passwordAuth.startSession('admin', account, {}, requestMeta(req));
        const issued = delivery.deliver(res, 'admin', tokens, delivery.modeForLogin(req));
        return { data: { ...issued, user: serialize.admin(account) } };
      },
    }),

    ...sessionRoutes(container, { audience: 'admin', tag: TAG, profile: adminProfile }),

    ...passwordRoutes(container, {
      audience: 'admin',
      tag: TAG,
      newPassword: adminPassword,
      forgot: {
        body: z.strictObject({ email }),
        example: { email: 'admin@example.com' },
        identifier: (body) => body.email,
      },
    }),
  ];
}
