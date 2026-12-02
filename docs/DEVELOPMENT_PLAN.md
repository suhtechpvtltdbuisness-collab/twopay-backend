# Development Plan

Modular monolith: Node.js, Express 5, JavaScript (ES modules), MongoDB (replica set). Redis is not used: rate limits,
lockouts, CAPTCHAs and cooldowns are stored in MongoDB.
TypeScript is not used (decided at the start of Phase 2).
All routes live under `/api/v1`.

## Phases

| Phase | Scope | Exit criteria | Status |
|---|---|---|---|
| 1 | Foundation: config, env validation, MongoDB, errors, logging, validation, security middleware, OpenAPI and Postman generation, health checks | Lint and tests pass; server boots against real MongoDB | Done |
| 2 | Admin, B2B and B2C auth; CAPTCHA; OTP; JWT with refresh rotation; sessions; RBAC; seed script; audit log writer | No token of one audience is accepted by another; auth tests pass | Done |
| 3 | Partner inquiries, approval and rejection, partner and customer management | Inquiry never creates an active partner without admin approval | Done |
| 4 | Wallet, double-checked ledger, idempotency, payments (Razorpay or Cashfree adapter), webhooks, payment refunds | Concurrent debit and duplicate webhook tests pass on a real replica set | Pending |
| 5 | Flight, bus, hotel, recharge and BBPS provider interfaces with mock adapters | Mock adapters are marked in responses and refuse to start in production | Pending |
| 6 | Commissions, settlements, refunds, notifications (MongoDB-backed job queue; BullMQ needs Redis), reports, support tickets | Commission entries cannot be duplicated | Pending |
| 7 | Security review, load testing, Docker and Compose, final documentation | Clean install from README works | Pending |

A phase starts only when the previous one passes lint and tests.

## Module layout

```
src/modules/<name>/
  <name>.routes.js     route declarations: auth, validation, handler and OpenAPI in one place
  <name>.service.js    business rules
  <name>.model.js      Mongoose schema and indexes
tests/<area>/          tests
```

The route declaration plays the controller role. Add a separate controller file only when a
handler grows beyond HTTP glue.

Folders are created when their phase starts, not as empty placeholders.

## Cross-cutting rules

- **Money:** integer paise only. No floating point.
- **Ledger:** a balance changes only inside a MongoDB transaction that also writes an immutable ledger entry.
- **Idempotency:** required for payments, wallet operations, bookings, recharges and settlements.
- **Token audiences:** `admin`, `b2b` and `b2c` tokens are separate and are not interchangeable.
- **Providers:** every external service sits behind an interface. Without real credentials only a clearly labelled mock exists, and it is disabled in production.
- **Documentation:** OpenAPI is generated from the same Zod schemas that validate requests. A test fails when the committed files are stale.

## Decisions needed before the phase that uses them

The recommendation is what will be built if nothing else is said.

| # | Phase | Question | Recommendation |
|---|---|---|---|
| 1 | 2 | Where do browser clients keep the refresh token? | **Built:** `httpOnly`, `SameSite` cookie (`Secure` in production) for browsers; body for other clients |
| 2 | 3 | `POST /admin/partners/:id/approve`: is `:id` an inquiry or a partner? | **Built:** moving an inquiry to `UNDER_REVIEW` creates the partner as `PENDING_APPROVAL`, so `:id` is always a partner id |
| 3 | 3 | `GET /b2b/partner-inquiries/status` is public. What proves ownership? | **Built:** reference number plus the mobile number used on the inquiry, rate limited |
| 4 | 4 | Razorpay or Cashfree first? | Razorpay; needs test-mode keys from you |
| 5 | 4 | Does the B2C wallet hold stored value (top-up) or only refunds and cashback? | Do not enable top-up until the licensing question below is answered |
| 6 | 5 | Which flight, bus, hotel, recharge and BBPS vendors? | Mocks until contracts and API documents are provided |

## Endpoints the specification implies but does not list

Booking, recharge, BBPS, commission, support-ticket, notification, report and most admin
management endpoints have capabilities described but no URLs. Their URLs will be proposed
at the start of the relevant phase.

## Not built from the specification (needs a decision)

- **Partner sub-users** ("manage permitted users if enabled"): needs the rules for who a partner may create and what they may do.
- **KYC and document upload for partners:** no fields or provider were specified.
- **Support requests:** planned for Phase 6.
- **Admin dashboard summary and reports:** planned for Phase 6.

## Legal and regulatory dependencies (need specialist review)

These are flags, not legal advice.

- **Stored-value wallets:** RBI Prepaid Payment Instrument rules may require authorisation or an issuing partner.
- **Collecting and splitting payments:** RBI Payment Aggregator rules; use a licensed aggregator and do not pool partner funds without advice.
- **BBPS:** access is through an onboarded Bharat BillPay operating unit or agent institution.
- **Card data:** keep it on the gateway's hosted checkout so PCI DSS scope stays minimal.
- **Personal data:** Digital Personal Data Protection Act 2023 and its rules (consent, retention, deletion, breach notice).
- **SMS:** TRAI DLT registration of sender ID and OTP templates.
- **KYC and AML:** partner onboarding and payout verification obligations.
- **Tax:** GST on fees and commissions, and tax deducted at source on commission payouts.
- **Security incidents and logs:** CERT-In reporting timelines and log retention.
- **Travel:** airline, bus and hotel supplier or aggregator agreements.
