import { z } from 'zod';

/**
 * Browsers send an Origin header and receive the refresh token as an httpOnly cookie, which
 * scripts cannot read. Other clients (mobile, server side) receive it in the body.
 * On refresh, the reply uses the same channel the token arrived on, so a cookie token can
 * never be turned into a script-readable one.
 */
export function createTokenDelivery(env) {
  const cookieName = (audience) => `rt_${audience}`;
  const cookieOptions = (audience) => ({
    httpOnly: true,
    secure: env.NODE_ENV === 'production',
    sameSite: env.COOKIE_SAMESITE,
    path: `/api/v1/${audience}/auth`,
  });

  return {
    modeForLogin: (req) => (req.get('origin') ? 'cookie' : 'body'),

    /** Returns the refresh token and the channel it came from. */
    read(req, audience, body) {
      if (body.refreshToken) return { token: body.refreshToken, mode: 'body' };
      return { token: req.cookies?.[cookieName(audience)], mode: 'cookie' };
    },

    deliver(res, audience, tokens, mode) {
      const data = { accessToken: tokens.accessToken, tokenType: 'Bearer', expiresIn: tokens.expiresIn };
      if (mode === 'body') return { ...data, refreshToken: tokens.refreshToken };
      res.cookie(cookieName(audience), tokens.refreshToken, {
        ...cookieOptions(audience),
        ...(tokens.persistent ? { expires: tokens.expiresAt } : {}),
      });
      return data;
    },

    clear(res, audience) {
      res.clearCookie(cookieName(audience), cookieOptions(audience));
    },
  };
}

export const tokenData = z.object({
  accessToken: z.string(),
  tokenType: z.literal('Bearer'),
  expiresIn: z.number().int(),
  refreshToken: z.string().optional(),
});
