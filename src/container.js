import { createBillpay } from './integrations/billpay/index.js';
import { createCcAvenue } from './integrations/payments/ccavenue.js';
import { createEmailSender } from './integrations/email/index.js';
import { createSmsSender } from './integrations/sms/index.js';
import { createSupplier } from './integrations/suppliers/index.js';
import { createRateLimiter } from './common/middleware/security.js';
import { createStore } from './database/store.js';
import { createAuditService } from './modules/audit-logs/audit.service.js';
import { createAdminOtpService } from './modules/auth/admin-otp.service.js';
import { createAuthGuards } from './modules/auth/authenticate.js';
import { createCustomerAuthService } from './modules/auth/customer-auth.service.js';
import { createLoginAttempts } from './modules/auth/login-attempts.js';
import { createPasswordAuthService } from './modules/auth/password-auth.service.js';
import { createSessionService } from './modules/auth/session.service.js';
import { createTokenDelivery } from './modules/auth/token-delivery.js';
import { createBillService } from './modules/bills/bill.service.js';
import { createCatalogueCache } from './modules/bills/catalogue-cache.js';
import { createCaptchaService } from './modules/captcha/captcha.service.js';
import { createOrderService } from './modules/orders/order.service.js';
import { createOtpService } from './modules/otp/otp.service.js';
import { createCustomerService } from './modules/customers/customer.service.js';
import { createInquiryService } from './modules/partner-inquiries/inquiry.service.js';
import { createPaymentService } from './modules/payments/payment.service.js';
import { createPartnerNotifications } from './modules/partners/partner-notifications.js';
import { createPartnerService } from './modules/partners/partner.service.js';
import { createAccessService } from './modules/roles/access.service.js';
import { createWalletService } from './modules/wallet/wallet.service.js';
import { createTokenService } from './security/token.service.js';

/**
 * Wires services together. Nothing connects to a dependency here. `overrides` lets tests
 * capture outgoing messages and lets the documentation generator skip rate limiting.
 */
export function createContainer({ env, logger, store = createStore(), overrides = {} }) {
  const sms = 'sms' in overrides ? overrides.sms : createSmsSender(env);
  const email = 'email' in overrides ? overrides.email : createEmailSender(env);

  // Sensitive endpoints: per IP (per minute unless stated), and closed if the store is unavailable.
  const limit =
    overrides.limit ??
    ((name, multiplier = 1, { max = env.AUTH_RATE_LIMIT_MAX * multiplier, windowSeconds = 60 } = {}) =>
      createRateLimiter(store, { name, windowSeconds, max, failOpen: false }));

  const supplier = createSupplier(env);
  const audit = createAuditService(logger);
  const tokens = createTokenService(env);
  const sessions = createSessionService({ tokens, audit });
  const attempts = createLoginAttempts({ env, store });
  const otp = createOtpService({ env, logger, store, sms });
  const notifications = createPartnerNotifications({ env, logger, email });

  const billpay = createBillpay(env, { logger, cache: createCatalogueCache(store) });
  const orders = createOrderService({ env, store, supplier });

  const bills = createBillService({ env, logger, billpay, orders, sms, otp });
  const gateway = createCcAvenue(env);

  return {
    env,
    store,
    limit,
    audit,
    supplier,
    orders,
    bills,
    payments: createPaymentService({ env, logger, gateway, billpay, bills, orders }),
    tokens,
    sessions,
    otp,
    adminOtp: createAdminOtpService({ env, logger, store, sms }),
    delivery: createTokenDelivery(env),
    guards: createAuthGuards({ tokens, sessions }),
    captcha: createCaptchaService({ env, store, generator: overrides.captchaGenerator }),
    passwordAuth: createPasswordAuthService({ env, logger, store, sessions, attempts, audit, email }),
    customerAuth: createCustomerAuthService({ env, otp, sessions, audit }),
    access: createAccessService({ audit, sessions }),
    inquiries: createInquiryService({ audit, notifications }),
    partners: createPartnerService({ audit, sessions, notifications }),
    customers: createCustomerService({ audit, sessions }),
    wallet: createWalletService({ audit }),
  };
}
