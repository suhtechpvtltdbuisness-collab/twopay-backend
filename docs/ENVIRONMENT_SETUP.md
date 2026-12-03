# Environment Setup

## Requirements

- Node.js 22 or newer
- MongoDB as a **replica set**. Transactions do not work on a standalone server, and the
  application refuses to start without them.

## MongoDB options

1. **Built-in dev replica set (no install):** `npm run db:dev`. The first run downloads a
   MongoDB binary. Data persists in `.data/mongo`. Development only: no authentication.
2. **Your own server or MongoDB Atlas:** set `MONGODB_URI`. Atlas clusters are replica sets already.

## Configuration

```bash
npm run setup:env    # creates .env with random secrets; never overwrites
```

Then set `SEED_SUPERADMIN_EMAIL` in `.env`, and with the database running:

```bash
npm run seed                      # roles, permissions, first super admin
npm run seed -- --demo-partner    # also a development-only B2B partner
```

Generated passwords are printed once. Seeding again changes no existing account.

**After updating the code, run `npm run seed` again** so new permissions reach the database.
Phase 3 added permissions to the `ADMIN` role.

Variables already set in the shell take precedence over `.env`. The application validates
configuration at startup and lists every invalid variable without printing values.

| Variable | Required | Notes |
|---|---|---|
| `NODE_ENV`, `PORT`, `API_BASE_URL` | yes | |
| `MONGODB_URI` | yes | Must point to a replica set and name the database, for example `.../twopaydb` |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `OTP_HASH_SECRET` | yes | 32+ characters, all different. `openssl rand -base64 48` |
| `CORS_ALLOWED_ORIGINS` | for browsers | Comma separated, no trailing slash, no `*` |
| `TRUST_PROXY` | behind a proxy | Number of proxies; otherwise rate limits apply to the proxy address |
| `SMS_PROVIDER`, `EMAIL_PROVIDER` | no | `console` for development; refused in production. Unset means 503 |
| `OTP_DEV_MODE` | no | `NODE_ENV=development` only |
| `B2B_PASSWORD_RESET_URL`, `ADMIN_PASSWORD_RESET_URL` | in production | Your frontend reset pages |
| `INQUIRY_RATE_LIMIT_PER_HOUR` | no | Public inquiry form, per IP. Default 5 |
| `PARTNER_ACTIVATION_TTL_HOURS` | no | Default 48 |

All other variables have defaults listed in `.env.example`.

## Tests

`npm test` starts a temporary MongoDB replica set and never touches your development database.

Jest runs with `--experimental-vm-modules` for ES module support. The warning it prints is
expected.

## Notes

- Port 5000 is used by AirPlay on macOS, so the example uses 4000.
- `npm audit` reports moderate issues in the Jest toolchain. `npm audit --omit=dev` was clean
  when Phase 2 was built; recheck before each release.
- `svg-captcha` has had no release since 2022. Review it before launch.
- Docker and Docker Compose files are part of Phase 7.

## Demo server

For frontend developers, before real suppliers and an SMS provider exist.

```
NODE_ENV=production
DEMO_MODE=true
SUPPLIER_PROVIDER=mock
MONGODB_URI=mongodb+srv://.../twopaydb_demo
DEMO_MOBILES=<10 digit test numbers, comma separated>
DEMO_ADMIN_EMAILS=<test admin emails, comma separated>
CORS_ALLOWED_ORIGINS=<frontend origin>
COOKIE_SAMESITE=none
```

- Listed numbers and admins receive `devOtp` in the response. Everyone else gets 503.
- Anyone who knows a listed number can sign in as that customer: use numbers that are not easy to guess.
  Admins still need the CAPTCHA and password. Do not list the super admin.
- Bookings are invented and `test-confirm` works. No money moves.
- Seed once with `npm run seed` against the demo database.
