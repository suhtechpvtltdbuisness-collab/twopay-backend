# Authentication and Authorization

Base URL: `/api/v1`. Request and response schemas: [API_DOCUMENTATION.md](API_DOCUMENTATION.md).

## Three separate applications

| Application | Path prefix | Sign in with | Session length (default) |
|---|---|---|---|
| B2C customer | `/b2c/auth` | Mobile number + OTP | 7 days |
| B2B partner | `/b2b/auth` | Username + password + CAPTCHA | 7 days, or 30 with "remember me" |
| Admin | `/admin/auth` | Email + password | 8 hours |

Tokens are bound to one application (JWT `aud`). A token from one is rejected by the others
with `401 INVALID_TOKEN`.

## Tokens

- **Access token:** JWT, 15 minutes. Send `Authorization: Bearer <token>`. Keep it in memory,
  not in `localStorage`.
- **Refresh token:** valid until the session ends. Each one works **once** and is replaced.
  Using an old one ends the session.
- Logout, password reset and disabling an account take effect immediately, including for
  access tokens that have not expired.

### Where the refresh token goes

| Request at sign-in | Delivery |
|---|---|
| Has an `Origin` header (browsers) | `httpOnly` cookie (`rt_admin`, `rt_b2b`, `rt_b2c`); not in the body |
| No `Origin` header (mobile, server, Postman) | `data.refreshToken` |

Refresh answers on the same channel the token arrived on.

Browser requirements:

- Use `credentials: "include"` on sign-in, refresh and logout.
- The frontend and API must be **same-site** (for example `partner.example.com` and
  `api.example.com`; locally use `localhost` for both, not a mix with `127.0.0.1`). If they
  cannot be, set `COOKIE_SAMESITE=none` in production and have this reviewed for CSRF risk.

### Refreshing

On `401 TOKEN_EXPIRED`, refresh once and retry. Run **only one refresh at a time**, including
across browser tabs (for example with the Web Locks API); two simultaneous refreshes with the
same token end the session.

```js
let refreshing;
export function refresh(audience) {
  refreshing ??= fetch(`${API}/${audience}/auth/refresh-token`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  }).finally(() => { refreshing = undefined; });
  return refreshing;
}
```

On `SESSION_REVOKED`, `INVALID_TOKEN` or `ACCOUNT_DISABLED`, discard tokens and show login.

## B2C: mobile OTP

1. `POST /b2c/auth/send-otp` `{ countryCode, mobile, acceptedTerms: true }` returns
   `{ requestId, expiresInSeconds, resendAfterSeconds }`.
2. `POST /b2c/auth/verify-otp` `{ requestId, otp }` returns tokens, `user`, `isNewCustomer`.

- Resend: `POST /b2c/auth/resend-otp` `{ requestId }`.
- Change number: call `send-otp` again.
- Limits: OTP valid 5 minutes; 30 seconds between sends; 5 sends per number per hour; 3 resends
  per request; 5 wrong attempts per OTP.
- The account is created on the first successful verification.

## B2B: password and CAPTCHA

1. `GET /b2b/auth/captcha` returns `{ captchaId, image }`.
2. `POST /b2b/auth/login` `{ username, password, rememberMe, captchaId, captchaAnswer }`.

- Each CAPTCHA allows one login attempt. Load a new one after any failure.
- `POST /b2b/auth/captcha/verify` is an optional pre-check and grants nothing.
- 5 failures lock the username for 15 minutes (`423 ACCOUNT_LOCKED`, `Retry-After`).
- Only partners with status `ACTIVE` can sign in. "Sign Up Now" submits a
  [partner inquiry](FRONTEND_INTEGRATION_GUIDE.md#partner-onboarding); it creates no account.
- A newly approved partner has no password until they use the emailed activation link. The
  link opens the reset password page and is valid for 48 hours.

## Admin

Two steps. Tokens are issued only after the second one.

1. `GET /admin/auth/captcha`, then `POST /admin/auth/login` `{ email, password, captchaId, captchaAnswer }`.
   Returns `{ requestId, expiresInSeconds, maskedMobile }` and texts a 6 digit OTP to the
   administrator's mobile. On a development server with `OTP_DEV_MODE` it also returns `devOtp`.
2. `POST /admin/auth/verify-otp` `{ requestId, otp }` returns the tokens and profile.

To resend, load a new CAPTCHA and call login again; only the newest code works. Stricter than B2B:
3 password failures lock for 30 minutes, passwords need 12 characters, sessions last 8 hours.
Outside development an administrator needs a mobile number and an SMS provider to sign in.

## Password reset (admin and B2B)

1. `POST .../forgot-password` (B2B: `{ username, captchaId, captchaAnswer }`; admin: `{ email }`).
   The answer is the same whether or not the account exists.
2. The email links to your reset page: `<reset page>#token=...`. Read the token from
   `location.hash`.
3. `POST .../reset-password` `{ token, newPassword }`. The token works once, for 30 minutes.

## Authorization (RBAC)

Admins and partners have one role; a role has permissions. Admin routes name the permission
they need (see the API reference). `GET /admin/auth/me` returns the user's `permissions`; use
them to hide actions. `*` means all. The server checks every request regardless of the UI.

| System role | Audience | Permissions |
|---|---|---|
| `SUPER_ADMIN` | admin | `*` |
| `ADMIN` | admin | `permissions:read`, `roles:read`, `admins:read`, `inquiries:read`, `inquiries:manage`, `partners:read`, `partners:manage`, `customers:read`, `customers:manage` |
| `B2B_PARTNER` | b2b | none yet |

An `ADMIN` cannot approve, reject or assign partners (`partners:approve`, `partners:assign`).

**Assigned partners:** without `partners:all`, an administrator sees and changes only partners
assigned to them; others answer `404`. Whoever starts reviewing an inquiry is assigned to it.
Inquiries themselves are visible to everyone with `inquiries:read`.

Nobody can grant, change or take over a permission they do not hold, or change their own role
or status. System roles cannot be edited.

## Development testing

- `SMS_PROVIDER=console` and `EMAIL_PROVIDER=console` print messages in the server terminal.
- `OTP_DEV_MODE=true` adds `devOtp` to OTP responses. The server refuses to start with it
  unless `NODE_ENV=development`.
- CAPTCHAs have no bypass. Open the `image` data URI in a browser to read one.

## Known limits (review before production)

- **No SMS or email vendor is integrated.** In production, OTP login and forgot password
  answer `503` until one is added.
- **No multi-factor authentication for admins.** Recommended before launch.
- Text CAPTCHAs can be solved by capable bots; they are one layer beside rate limits and lockout.
- Lockout lets someone who knows a username lock it temporarily.
- OTP limits are per number and per IP. Add a global spend limit with the SMS vendor to
  contain SMS pumping.
- All allowed web origins are trusted equally; consider separating admin origins.
