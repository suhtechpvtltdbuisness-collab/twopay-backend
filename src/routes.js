import { adminAuthRoutes } from './modules/auth/admin-auth.routes.js';
import { b2bAuthRoutes } from './modules/auth/b2b-auth.routes.js';
import { b2cAuthRoutes } from './modules/auth/b2c-auth.routes.js';
import { customerRoutes } from './modules/customers/customer.routes.js';
import { healthRoutes } from './modules/health/health.routes.js';
import { inquiryRoutes } from './modules/partner-inquiries/inquiry.routes.js';
import { partnerRoutes } from './modules/partners/partner.routes.js';
import { accessRoutes } from './modules/roles/access.routes.js';

/** Every API route. The server and the documentation generator both read this list. */
export function apiRoutes(container, { healthChecks = {} } = {}) {
  return [
    ...healthRoutes(healthChecks),
    ...adminAuthRoutes(container),
    ...b2bAuthRoutes(container),
    ...b2cAuthRoutes(container),
    ...accessRoutes(container),
    ...inquiryRoutes(container),
    ...partnerRoutes(container),
    ...customerRoutes(container),
  ];
}
