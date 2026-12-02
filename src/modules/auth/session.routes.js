/* Refresh, logout and "me" behave the same for all three applications. */
import { z } from 'zod';
import { AppError } from '../../common/errors/app-error.js';
import { defineRoute } from '../../docs/route.js';
import { requestMeta } from '../audit-logs/audit.service.js';
import { loadActiveAccount } from './accounts.js';
import { bearerToken } from './authenticate.js';
import { serialize } from './serializers.js';
import { tokenData } from './token-delivery.js';

const refreshBody = z.strictObject({ refreshToken: z.string().min(1).max(2048).optional() });

export function sessionRoutes(container, { audience, tag, profile }) {
  const { delivery, sessions, tokens, audit, limit } = container;
  const base = `/${audience}/auth`;
  const example = { refreshToken: `{{${audience}RefreshToken}}` };

  return [
    defineRoute({
      method: 'post',
      path: `${base}/refresh-token`,
      tag,
      summary: `${tag}: refresh tokens`,
      description:
        'Browsers: send `{}` with `credentials: "include"`; the cookie is read and replaced. Other clients: send `refreshToken`. Each refresh token works once, and reusing an old one ends the session, so never run two refreshes at the same time.',
      request: { body: refreshBody },
      example,
      success: { data: tokenData },
      errors: ['AUTH_REQUIRED', 'INVALID_TOKEN', 'TOKEN_EXPIRED', 'SESSION_REVOKED', 'ACCOUNT_DISABLED'],
      middleware: [limit(`${audience}-refresh`, 3)],
      handler: async ({ body, req, res }) => {
        const { token, mode } = delivery.read(req, audience, body);
        if (!token) throw new AppError('AUTH_REQUIRED');
        const issued = await sessions.rotate({
          audience,
          refreshToken: token,
          assertAccountActive: (userId) => loadActiveAccount(audience, userId),
          meta: requestMeta(req),
        });
        return { data: delivery.deliver(res, audience, issued, mode) };
      },
    }),

    defineRoute({
      method: 'post',
      path: `${base}/logout`,
      tag,
      summary: `${tag}: logout`,
      description:
        'Ends the session identified by the refresh token (cookie or body) or by the access token. Access tokens of the session stop working immediately.',
      request: { body: refreshBody },
      example,
      success: { message: 'Logged out', data: z.null() },
      errors: ['AUTH_REQUIRED', 'INVALID_TOKEN', 'TOKEN_EXPIRED'],
      handler: async ({ body, req, res }) => {
        const { token } = delivery.read(req, audience, body);
        const access = bearerToken(req);
        if (!token && !access) throw new AppError('AUTH_REQUIRED');
        const claims = token ? await tokens.verifyRefresh(token, audience) : await tokens.verifyAccess(access, audience);
        const session = await sessions.findActive({ audience, ...claims });
        if (session) {
          await sessions.revoke(session._id, 'LOGOUT');
          await audit.recordSafe({
            actorType: audience.toUpperCase(),
            actorId: claims.userId,
            action: 'AUTH_LOGOUT',
            ...requestMeta(req),
          });
        }
        delivery.clear(res, audience);
        return { data: null };
      },
    }),

    defineRoute({
      method: 'get',
      path: `${base}/me`,
      tag,
      summary: `${tag}: current user`,
      auth: { audience },
      success: { data: profile },
      handler: async ({ req }) => ({ data: serialize[audience](req.auth.account) }),
    }),
  ];
}
