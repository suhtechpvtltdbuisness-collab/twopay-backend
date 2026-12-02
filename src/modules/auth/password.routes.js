import { z } from 'zod';
import { defineRoute } from '../../docs/route.js';
import { requestMeta } from '../audit-logs/audit.service.js';

const RESET_NOTE =
  'The reset link opens your reset page with the token after `#token=`. Read it from the URL fragment and send it here. A successful reset ends every session of the account.';

/** Forgot and reset password. `request` describes how the account is identified. */
export function passwordRoutes(container, { audience, tag, forgot, newPassword }) {
  const { passwordAuth, limit } = container;
  const base = `/${audience}/auth`;

  return [
    defineRoute({
      method: 'post',
      path: `${base}/forgot-password`,
      tag,
      summary: `${tag}: forgot password`,
      description: `Always answers the same way, whether or not the account exists. ${forgot.note ?? ''}`.trim(),
      request: { body: forgot.body },
      example: forgot.example,
      success: { message: 'If the account exists, a reset link has been sent', data: z.null() },
      errors: ['SERVICE_UNAVAILABLE', ...(forgot.errors ?? [])],
      middleware: [limit(`${audience}-forgot`)],
      handler: async ({ body, req }) => {
        await forgot.verify?.(body);
        await passwordAuth.forgotPassword(audience, forgot.identifier(body), requestMeta(req));
        return { data: null };
      },
    }),

    defineRoute({
      method: 'post',
      path: `${base}/reset-password`,
      tag,
      summary: `${tag}: reset password`,
      description: RESET_NOTE,
      request: { body: z.strictObject({ token: z.string().min(20).max(200), newPassword }) },
      example: { token: 'token-from-the-reset-link', newPassword: 'a-new-long-passphrase-7' },
      success: { message: 'Password updated. Please log in again', data: z.null() },
      errors: ['INVALID_RESET_TOKEN'],
      middleware: [limit(`${audience}-reset`)],
      handler: async ({ body, req }) => {
        await passwordAuth.resetPassword(audience, body, requestMeta(req));
        return { data: null };
      },
    }),
  ];
}
