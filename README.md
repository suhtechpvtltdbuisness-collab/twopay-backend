# TwoPay-like Platform: Backend

REST API for three separate client applications: B2B partner portal, B2C customer portal and
admin portal. Backend only.

Node.js, Express 5, JavaScript (ES modules), MongoDB (replica set), Zod, OpenAPI 3.1.

## Status

**Phases 1 to 3 are complete:** foundation, authentication and authorization, and partner and
customer management. There is no wallet, payment or booking API yet.

| Area | State |
|---|---|
| Health checks, OpenAPI | Implemented, tested |
| Admin auth (6 endpoints) | Implemented, tested |
| B2B auth with CAPTCHA (8 endpoints) | Implemented, tested |
| B2C OTP auth (6 endpoints) | Implemented, tested with captured SMS |
| Admin roles, permissions, administrators (7 endpoints) | Implemented, tested |
| Partner inquiries (5 endpoints) | Implemented, tested |
| Partner approval and management (8 endpoints) | Implemented, tested |
| Customer management and profile (4 endpoints) | Implemented, tested |
| SMS and email delivery | **Mock only** (`console`, development). No vendor integrated |
| Wallet, payments, bookings, everything else | Pending |

Upgrading from an earlier phase: run `npm run seed` once.

Remaining phases and open decisions: [docs/DEVELOPMENT_PLAN.md](docs/DEVELOPMENT_PLAN.md).

## Quick start

Needs Node.js 22+. No Redis is needed.

```bash
npm install
npm run setup:env                 # creates .env with secrets
# set SEED_SUPERADMIN_EMAIL in .env
npm run db:dev                    # terminal 1: local MongoDB replica set
npm run seed -- --demo-partner    # terminal 2: prints the passwords once
npm run dev                       # API on http://localhost:4000
```

Swagger UI: <http://localhost:4000/api/v1/docs>

Details: [docs/ENVIRONMENT_SETUP.md](docs/ENVIRONMENT_SETUP.md).

## Commands

| Command | Purpose |
|---|---|
| `npm run dev` / `npm start` | Run with reload / without |
| `npm run db:dev` | Local MongoDB replica set (development only) |
| `npm run setup:env` | Create `.env` |
| `npm run seed` | Roles, permissions, first super admin |
| `npm run lint` | ESLint |
| `npm test` | Tests (start their own MongoDB) |
| `npm run docs:generate` | Regenerate the generated documents |

## Documentation

- [Authentication and authorization](docs/AUTHENTICATION_FLOW.md)
- [Frontend integration guide](docs/FRONTEND_INTEGRATION_GUIDE.md)
- [Environment setup](docs/ENVIRONMENT_SETUP.md)
- Generated: [API reference](docs/API_DOCUMENTATION.md), [OpenAPI](docs/openapi.json),
  [Postman collection](postman/twopay.postman_collection.json),
  [database schema](docs/DATABASE_SCHEMA.md), [error codes](docs/ERROR_CODES.md)

## Adding an endpoint

Declare it with `defineRoute` in the module's routes file and include it in `src/routes.js`.
Set `auth: { audience, permission }` for protected routes. That one declaration drives access
control, validation and documentation. Then run `npm run docs:generate`; a test fails if the
generated files are stale.

- Use `z.strictObject` for request bodies so unexpected fields such as `role` are rejected.
- Mongoose `sanitizeFilter` is on: wrap your own query operators in `mongoose.trusted()`.
- Add new permissions to `src/modules/roles/permission-catalog.js`, then run `npm run seed`.
# twopay-backend
