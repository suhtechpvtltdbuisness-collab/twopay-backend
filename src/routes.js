import { adminAuthRoutes } from './modules/auth/admin-auth.routes.js';
import { b2bAuthRoutes } from './modules/auth/b2b-auth.routes.js';
import { b2cAuthRoutes } from './modules/auth/b2c-auth.routes.js';
import { billRoutes } from './modules/bills/bill.routes.js';
import { busRoutes } from './modules/buses/bus.routes.js';
import { contentRoutes } from './modules/content/content.routes.js';
import { customerRoutes } from './modules/customers/customer.routes.js';
import { flightRoutes } from './modules/flights/flight.routes.js';
import { healthRoutes } from './modules/health/health.routes.js';
import { offerRoutes } from './modules/offers/offer.routes.js';
import { orderRoutes } from './modules/orders/order.routes.js';
import { inquiryRoutes } from './modules/partner-inquiries/inquiry.routes.js';
import { partnerRoutes } from './modules/partners/partner.routes.js';
import { paymentRoutes } from './modules/payments/payment.routes.js';
import { rechargeRoutes } from './modules/recharge/recharge.routes.js';
import { accessRoutes } from './modules/roles/access.routes.js';
import { supportRoutes } from './modules/support/support.routes.js';
import { dashboardRoutes } from './modules/dashboard/dashboard.routes.js';
import { employeeRoutes } from './modules/employees/employee.routes.js';
import { masterRoutes } from './modules/masters/master.routes.js';
import { memberRoutes } from './modules/members/member.routes.js';
import { notificationRoutes } from './modules/notifications/notification.routes.js';
import { walletRoutes } from './modules/wallet/wallet.routes.js';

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
    ...flightRoutes(container),
    ...busRoutes(container),
    ...rechargeRoutes(container),
    ...billRoutes(container),
    ...orderRoutes(container),
    ...paymentRoutes(container),
    ...offerRoutes(container),
    ...supportRoutes(container),
    ...contentRoutes(),
    ...dashboardRoutes(container),
    ...masterRoutes(container),
    ...employeeRoutes(container),
    ...memberRoutes(),
    ...walletRoutes(container),
    ...notificationRoutes(),
  ];
}
