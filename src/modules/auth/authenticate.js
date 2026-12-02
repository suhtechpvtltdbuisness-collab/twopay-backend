import { AppError } from '../../common/errors/app-error.js';
import { loadActiveAccount, permissionKeys } from './accounts.js';

export function bearerToken(req) {
  const [scheme, token] = (req.get('authorization') ?? '').split(' ');
  return scheme?.toLowerCase() === 'bearer' && token ? token : null;
}

export function createAuthGuards({ tokens, sessions }) {
  return {
    /** Accepts only access tokens issued for `audience`, with a live session and active account. */
    authenticate(audience) {
      return async (req, _res, next) => {
        const token = bearerToken(req);
        if (!token) throw new AppError('AUTH_REQUIRED');
        const claims = await tokens.verifyAccess(token, audience);
        // Checked on every request so logout and disabling take effect immediately.
        if (!(await sessions.findActive({ audience, ...claims }))) throw new AppError('SESSION_REVOKED');
        const account = await loadActiveAccount(audience, claims.userId);
        req.auth = { audience, ...claims, account, permissions: new Set(permissionKeys(account)) };
        next();
      };
    },

    requirePermission(permission) {
      return (req, _res, next) => {
        const { permissions } = req.auth;
        if (!permissions.has('*') && !permissions.has(permission)) throw new AppError('FORBIDDEN');
        next();
      };
    },
  };
}
