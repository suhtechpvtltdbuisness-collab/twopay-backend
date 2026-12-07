# Admin panel: which API each screen uses

All paths start with `/api/v1/admin` and need the admin access token, except the sign-in calls.
Request and response fields are in [API_DOCUMENTATION.md](API_DOCUMENTATION.md).

| Screen | API |
|---|---|
| Sign in | `GET /auth/captcha`, `POST /auth/login`, `POST /auth/verify-otp` |
| Profile, sign out | `GET /auth/me`, `POST /auth/logout` |
| Dashboard | `GET /dashboard?days=7` |
| Administrators, add, access control | `GET /admins`, `POST /admins`, `PATCH /admins/:id` |
| Roles, permissions | `GET /roles`, `POST /roles`, `PATCH /roles/:id`, `GET /permissions` |
| Department Master | `GET, POST /departments`; `GET, PATCH, DELETE /departments/:id` |
| Designation Master | `GET, POST /designations`; `PATCH, DELETE /designations/:id` |
| Manage Banner | `GET, POST /banners`; `PATCH, DELETE /banners/:id` |
| Membership, Manage User | `GET /members?userType=&search=&from=&to=&status=`, `GET /members/:id` |
| Retailer directory | `GET /partners`, `GET /partners/summary` |
| Add Retailer | `POST /partners`, then `POST /partners/:id/approve` |
| Retailer profile | `GET /partners/:id`, `GET /partners/:id/wallet`, `PATCH /partners/:id/status` |
| Manage Wallet | `GET /wallet/summary`, `GET /wallet/transactions` |
| Credit / Debit history | `GET /wallet/transactions?type=CREDIT` or `DEBIT` |
| Transaction details | `GET /wallet/transactions/:id` |
| Make Payment, review | `POST /wallet/payments` (history: `GET /wallet/transactions?type=CREDIT`) |
| Employees | `GET, POST /employees`; `GET, PATCH /employees/:id` |
| Support tickets | `GET /support/tickets`, `GET /support/tickets/summary`, `GET /support/tickets/:id`, `PATCH /support/tickets/:id/status`, `POST /support/tickets/:id/reply` |
| Notifications | `GET /notifications`, `POST /notifications/read-all` |

## Changes the panel needs before it can use these

| Panel today | What the API needs |
|---|---|
| Sign in with username and password | Email and password, a CAPTCHA, then an OTP step |
| Add administrator: name, role, status | Also email, mobile and an initial password; new accounts start active |
| Add Retailer: business, contact, phone | Also business type, last name and email (the activation link is emailed) |
| Add Employee: name, department, designation | Send ids (`departmentId`, `designationId`), not names |
| Make Payment: amount in rupees, recipient name | `amountPaise`, `partnerId` and an `idempotencyKey` |
| Record URLs use codes such as `EMP-018` | Use `id` in URLs and show `code` |
| Status labels `Active`, `Inactive` | API values are upper case, for example `ACTIVE` |

## Not provided

- **Register** and **Mobile OTP sign-in:** open registration would let anyone create an administrator, and
  OTP alone would remove the password from admin sign-in. Administrators are added in Admin Console.
- **API Balance:** no upstream provider is connected, so `apiBalancePaise` is `null`.
- **Header "Search workspace":** no result screen is designed.
- **Role status** and **employee permissions tab:** roles have no status, and employees do not sign in.
- **Banner file upload:** send an HTTPS image address.
