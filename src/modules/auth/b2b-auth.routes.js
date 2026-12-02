import { z } from 'zod';
import { partnerPassword, submittedPassword, username } from '../../common/validators/fields.js';
import { defineRoute } from '../../docs/route.js';
import { requestMeta } from '../audit-logs/audit.service.js';
import { passwordRoutes } from './password.routes.js';
import { partnerProfile, serialize } from './serializers.js';
import { sessionRoutes } from './session.routes.js';
import { tokenData } from './token-delivery.js';

const TAG = 'B2B Auth';
const captchaFields = {
  captchaId: z.string().min(10).max(64),
  captchaAnswer: z.string().trim().min(1).max(12),
};
const captchaExample = { captchaId: '{{b2bCaptchaId}}', captchaAnswer: 'type-the-answer' };

export function b2bAuthRoutes(container) {
  const { captcha, passwordAuth, delivery, limit } = container;

  return [
    defineRoute({
      method: 'get',
      path: '/b2b/auth/captcha',
      tag: TAG,
      summary: `${TAG}: new CAPTCHA`,
      description:
        'Put `image` directly in an `<img src>`. Keep `captchaId` and submit it with the answer. Call again for the refresh button. Answers are not case sensitive.',
      success: { data: z.object({ captchaId: z.string(), image: z.string(), expiresInSeconds: z.number().int() }) },
      middleware: [limit('b2b-captcha', 3)],
      handler: async () => ({ data: await captcha.create() }),
    }),

    defineRoute({
      method: 'post',
      path: '/b2b/auth/captcha/verify',
      tag: TAG,
      summary: `${TAG}: pre-check a CAPTCHA`,
      description:
        'Optional, for inline form feedback. Login checks the CAPTCHA again, so send the same values there. After 3 wrong answers the CAPTCHA is discarded.',
      request: { body: z.strictObject(captchaFields) },
      example: captchaExample,
      success: { data: z.object({ valid: z.literal(true) }) },
      errors: ['INVALID_CAPTCHA'],
      middleware: [limit('b2b-captcha-verify', 3)],
      handler: async ({ body }) => {
        await captcha.precheck(body.captchaId, body.captchaAnswer);
        return { data: { valid: true } };
      },
    }),

    defineRoute({
      method: 'post',
      path: '/b2b/auth/login',
      tag: TAG,
      summary: `${TAG}: login`,
      description:
        'A CAPTCHA works for one login attempt: load a new one after any failure. `rememberMe` keeps the session for longer and keeps the cookie after the browser closes.',
      request: {
        body: z.strictObject({
          username,
          password: submittedPassword,
          rememberMe: z.boolean().default(false),
          ...captchaFields,
        }),
      },
      example: { username: 'demo.partner', password: 'your-password', rememberMe: false, ...captchaExample },
      success: { message: 'Logged in', data: tokenData.extend({ user: partnerProfile }) },
      errors: ['INVALID_CAPTCHA', 'INVALID_CREDENTIALS', 'ACCOUNT_LOCKED', 'ACCOUNT_DISABLED'],
      middleware: [limit('b2b-login')],
      handler: async ({ body, req, res }) => {
        await captcha.consume(body.captchaId, body.captchaAnswer);
        const { account, tokens } = await passwordAuth.login(
          'b2b',
          { identifier: body.username, password: body.password, rememberMe: body.rememberMe },
          requestMeta(req),
        );
        const issued = delivery.deliver(res, 'b2b', tokens, delivery.modeForLogin(req));
        return { data: { ...issued, user: serialize.b2b(account) } };
      },
    }),

    ...sessionRoutes(container, { audience: 'b2b', tag: TAG, profile: partnerProfile }),

    ...passwordRoutes(container, {
      audience: 'b2b',
      tag: TAG,
      newPassword: partnerPassword,
      forgot: {
        body: z.strictObject({ username, ...captchaFields }),
        example: { username: 'demo.partner', ...captchaExample },
        note: 'Requires a CAPTCHA.',
        errors: ['INVALID_CAPTCHA'],
        verify: (body) => captcha.consume(body.captchaId, body.captchaAnswer),
        identifier: (body) => body.username,
      },
    }),
  ];
}
