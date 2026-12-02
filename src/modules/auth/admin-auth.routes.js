import { z } from 'zod';
import { adminPassword, email, submittedPassword } from '../../common/validators/fields.js';
import { defineRoute } from '../../docs/route.js';
import { requestMeta } from '../audit-logs/audit.service.js';
import { passwordRoutes } from './password.routes.js';
import { adminProfile, serialize } from './serializers.js';
import { sessionRoutes } from './session.routes.js';
import { tokenData } from './token-delivery.js';

const TAG = 'Admin Auth';

export function adminAuthRoutes(container) {
  const { passwordAuth, delivery, limit } = container;

  return [
    defineRoute({
      method: 'post',
      path: '/admin/auth/login',
      tag: TAG,
      summary: `${TAG}: login`,
      description:
        'Admin accounts lock after fewer failures and for longer than partner accounts. Sessions are short, have no "remember me", and the cookie is dropped when the browser closes.',
      request: { body: z.strictObject({ email, password: submittedPassword }) },
      example: { email: 'admin@example.com', password: 'your-password' },
      success: { message: 'Logged in', data: tokenData.extend({ user: adminProfile }) },
      errors: ['INVALID_CREDENTIALS', 'ACCOUNT_LOCKED', 'ACCOUNT_DISABLED'],
      middleware: [limit('admin-login')],
      handler: async ({ body, req, res }) => {
        const { account, tokens } = await passwordAuth.login(
          'admin',
          { identifier: body.email, password: body.password },
          requestMeta(req),
        );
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
