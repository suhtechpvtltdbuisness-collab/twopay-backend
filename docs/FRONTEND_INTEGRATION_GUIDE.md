# Frontend Integration Guide

Available now: health, sign-in for all three applications, partner inquiries and onboarding,
customer profile, and admin management of roles, administrators, partners and customers. Sign-in flows and token handling: [AUTHENTICATION_FLOW.md](AUTHENTICATION_FLOW.md).

## Base URL

`http://localhost:4000/api/v1` in development. Send and expect JSON.

## Response envelope

Success:

```json
{ "success": true, "message": "Request completed successfully", "data": {}, "meta": null }
```

Error:

```json
{
  "success": false,
  "message": "Validation failed",
  "error": { "code": "VALIDATION_ERROR", "details": [{ "field": "body.email", "message": "Invalid email address" }] }
}
```

Branch on `error.code`. See [ERROR_CODES.md](ERROR_CODES.md).

## Lists

| Query | Meaning | Default |
|---|---|---|
| `page` | From 1 | 1 |
| `limit` | 1 to 100 | 20 |
| `sortBy` | Fields allowed by that endpoint | endpoint specific |
| `sortOrder` | `asc` or `desc` | `desc` |
| `search` | Up to 100 characters | |
| `from`, `to` | ISO 8601 date-time with offset, e.g. `2026-01-31T00:00:00+05:30` (encode `+` as `%2B`) | |

List responses carry `meta: { page, limit, total, totalPages }`. Unknown query parameters are
rejected.

## Requests

- Unknown body fields are rejected.
- Object keys must not start with `$`, contain `.`, or be `__proto__`, `constructor` or `prototype`.
- Money will be sent and returned as integer paise (`₹10.50` is `1050`).

## Headers

- `X-Request-Id` is returned on every response. Show or log it for support. You may send your
  own (8 to 64 letters, digits, `_` or `-`).
- On `429`, wait for `Retry-After` seconds.

## Partner onboarding

| Step | Who | Call | Result |
|---|---|---|---|
| 1 | Applicant | `POST /b2b/partner-inquiries` | Inquiry `PENDING`; show `referenceNumber` |
| 2 | Applicant | `GET /b2b/partner-inquiries/status?referenceNumber=&mobile=` | Current status |
| 3 | Admin | `PATCH /admin/partner-inquiries/:id/status` `UNDER_REVIEW` | Partner `PENDING_APPROVAL`; response has `partnerId` |
| 4 | Approver | `POST /admin/partners/:partnerId/approve` | Partner `ACTIVE`, inquiry `APPROVED`, activation email |
| 4 | Approver | `POST /admin/partners/:partnerId/reject` | Both `REJECTED` |
| 5 | Partner | Link in email, then `POST /b2b/auth/reset-password` | Can sign in |

```
Inquiry:  PENDING -> UNDER_REVIEW -> APPROVED
              \            \-----> REJECTED
               \------------------> REJECTED
Partner:  PENDING_APPROVAL -> ACTIVE <-> SUSPENDED
                    \------> REJECTED
```

- `mobile` in inquiry and partner requests is 10 digits; responses use `+91XXXXXXXXXX`.
- On `409 DUPLICATE_RESOURCE` from the form, tell the applicant to contact support. The API
  deliberately does not say whether the email or the mobile matched.
- On `409 INVALID_STATUS_TRANSITION`, reload the record: someone else may have acted on it.
- The B2B reset password page also serves as the activation page.

## CORS

Your origin (scheme, host and port) must be in `CORS_ALLOWED_ORIGINS`. Credentialed requests
are allowed.

## Tools

- Swagger UI: `/api/v1/docs`
- Postman: import `postman/twopay.postman_collection.json` and follow the instructions in the
  collection description. Set `baseUrl` and your sign-in variables; tokens and record ids are
  captured from responses.

## Bill payments (Bharat Connect)

The browser calls only these APIs. It never calls BillAvenue and never holds its keys. Money is in paise.

| Step | API |
|---|---|
| Categories, billers | `GET /b2c/bills/categories`, `GET /b2c/bills/billers?category=` |
| Form fields and rules | `GET /b2c/bills/billers/:id`, `GET /b2c/bills/billers/:id/plans` |
| Fetch the bill | `POST /b2c/bills/fetch` with `billerId` and `params: [{name, value}]` |
| Check details (prepaid and similar) | `POST /b2c/bills/validate` |
| Create the payment | `POST /b2c/bills/orders` |
| Pay with CCAvenue | `POST /b2c/orders/:id/pay`, then submit the returned form |
| Pay without a gateway (development) | `POST /b2c/orders/:id/test-confirm` |
| Receipt, pending check | `GET /b2c/orders/:id`, `GET /b2c/bills/orders/:id/status` |
| Search | `GET /b2c/bills/transactions?txnRefId=` or `?from=&to=` |
| Complaints | `GET /b2c/bills/complaint-dispositions`, `POST /b2c/bills/complaints`, `GET /b2c/bills/complaints/:complaintId` |

Which path to take, from the biller's rules:
- `fetchRequirement` is not `NOT_SUPPORTED`: fetch, then create the order with `quoteId`.
- `validationRequirement` is `MANDATORY` and there is no fetch: validate, then create with `validationId`.
- `quickPay`: create directly with `billerId`, `params` and `amountPaise` (or `planId`).

Order status: `PENDING_PAYMENT`, `PROCESSING` (outcome awaited), `CONFIRMED`, `FAILED` (refund pending).
The BBPS Transaction ID is `providerReference`.

On the mock network, a first field ending `8888` fails and one ending `9999` stays pending.

## Switching to BillAvenue

Set `BILLPAY_PROVIDER=billavenue` and the `BILLAVENUE_*` values (see `.env.example`) on the server only.
The server's fixed IP must be whitelisted by BillAvenue. The connector has not yet been run against them.
Not built yet: the callback URL for awaited payments and refunds, and CCAvenue's status and refund APIs.
