import { z } from 'zod';

const optional = z.string().optional();
const boolFlag = z.enum(['true', 'false']).transform((v) => v === 'true');
const duration = (fallback) =>
  z.string().regex(/^\d+[smhd]$/, 'must look like 15m, 8h or 7d').default(fallback);
const positiveInt = (fallback) => z.coerce.number().int().positive().default(fallback);
const secret = z.string().min(32, 'must be at least 32 characters');

const csv = (fallback) =>
  z
    .string()
    .default(fallback)
    .transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean));

const origin = z
  .url({ protocol: /^https?$/ })
  .refine((v) => URL.canParse(v) && new URL(v).origin === v, 'must be an origin with no path or trailing slash');

const SECRET_KEYS = ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET', 'OTP_HASH_SECRET'];

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']),
    PORT: z.coerce.number().int().min(0).max(65535),
    API_BASE_URL: z.url({ protocol: /^https?$/ }),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    TRUST_PROXY: z.coerce.number().int().min(0).default(0),
    CORS_ALLOWED_ORIGINS: csv('').pipe(z.array(origin)),
    REQUEST_BODY_LIMIT: z.string().regex(/^\d+(b|kb|mb)$/).default('100kb'),
    RATE_LIMIT_WINDOW_SECONDS: positiveInt(60),
    RATE_LIMIT_MAX: positiveInt(300),
    AUTH_RATE_LIMIT_MAX: positiveInt(10),
    INQUIRY_RATE_LIMIT_PER_HOUR: positiveInt(5),
    DOCS_ENABLED: boolFlag.optional(),

    // Without a database name MongoDB silently writes to "test".
    MONGODB_URI: z
      .string()
      .regex(/^mongodb(\+srv)?:\/\//, 'must be a mongodb:// or mongodb+srv:// URI')
      .regex(/\/\/[^/]+\/[^/?]+(\?|$)/, 'must name the database, for example .../twopaydb'),

    JWT_ACCESS_SECRET: secret,
    JWT_REFRESH_SECRET: secret,
    JWT_ACCESS_EXPIRES_IN: duration('15m'),
    JWT_REFRESH_EXPIRES_IN: duration('7d'),
    REMEMBER_ME_EXPIRES_IN: duration('30d'),
    ADMIN_SESSION_EXPIRES_IN: duration('8h'),
    COOKIE_SAMESITE: z.enum(['strict', 'lax', 'none']).default('strict'),

    MAX_LOGIN_ATTEMPTS: positiveInt(5),
    LOCKOUT_MINUTES: positiveInt(15),
    ADMIN_MAX_LOGIN_ATTEMPTS: positiveInt(3),
    ADMIN_LOCKOUT_MINUTES: positiveInt(30),
    CAPTCHA_TTL_SECONDS: positiveInt(300),
    PASSWORD_RESET_TTL_MINUTES: positiveInt(30),
    PARTNER_ACTIVATION_TTL_HOURS: positiveInt(48),
    B2B_PASSWORD_RESET_URL: z.url().default('http://localhost:3000/reset-password'),
    ADMIN_PASSWORD_RESET_URL: z.url().default('http://localhost:3002/reset-password'),

    OTP_HASH_SECRET: secret,
    OTP_TTL_SECONDS: positiveInt(300),
    OTP_RESEND_COOLDOWN_SECONDS: positiveInt(30),
    OTP_MAX_ATTEMPTS: positiveInt(5),
    OTP_MAX_RESENDS: positiveInt(3),
    OTP_MAX_SENDS_PER_HOUR: positiveInt(5),
    OTP_DEV_MODE: boolFlag.default(false),
    ALLOWED_COUNTRY_CODES: csv('+91').pipe(z.array(z.string().regex(/^\+\d{1,3}$/)).min(1)),

    // "console" prints messages to the terminal for local development. No real vendor is integrated yet.
    // "ping4sms" sends real SMS through Satzilio (STPL); it needs SMS_API_KEY and SMS_SENDER_ID.
    SMS_PROVIDER: z.enum(['console', 'ping4sms']).optional(),
    SMS_API_KEY: optional,
    SMS_SENDER_ID: optional,
    SMS_ROUTE: optional,
    // DLT template ID of the "bill payment successful" SMS.
    SMS_BILL_SUCCESS_TEMPLATE_ID: optional,
    // DLT template ID of the OTP SMS (customer and admin logins).
    SMS_OTP_TEMPLATE_ID: optional,
    // DLT template ID of the "complaint registered" SMS.
    SMS_COMPLAINT_TEMPLATE_ID: optional,
    EMAIL_PROVIDER: z.enum(['console']).optional(),
    EMAIL_API_KEY: optional,

    // "mock" returns invented flights, buses, plans and bills. No real supplier is integrated yet.
    SUPPLIER_PROVIDER: z.enum(['mock']).optional(),

    // Flights. Unset follows SUPPLIER_PROVIDER. "tripjack" books real flights: UAT uses apitest.tripjack.com,
    // production uses api.tripjack.com. The key stays on the server only.
    FLIGHT_PROVIDER: z.enum(['mock', 'tripjack']).optional(),
    TRIPJACK_API_KEY: optional,
    TRIPJACK_BASE_URL: z.url({ protocol: /^https$/ }).default('https://apitest.tripjack.com'),

    // Bill payments (Bharat Connect). Unset follows SUPPLIER_PROVIDER.
    BILLPAY_PROVIDER: z.enum(['mock', 'billavenue']).optional(),
    BILLAVENUE_BASE_URL: z.url({ protocol: /^https$/ }).default('https://stgapi.billavenue.com/billpay'),
    BILLAVENUE_ACCESS_CODE: optional,
    BILLAVENUE_WORKING_KEY: optional,
    BILLAVENUE_IV: z.string().regex(/^[0-9a-fA-F]{32}$/, 'must be 32 hex characters').optional(),
    BILLAVENUE_INSTITUTE_ID: optional,
    BILLAVENUE_AGENT_ID: optional,
    BILLAVENUE_DEVICE_MAC: z.string().default('01-23-45-67-89-ab'),
    BILLAVENUE_BILLER_IDS: csv('OTME00005XXZ43,OTNS00005XXZ43'),

    // A shared demo server for frontend developers: mock suppliers, and OTPs shown in the
    // response for the listed test accounts only. Never switch on for real customers.
    DEMO_MODE: boolFlag.default(false),
    DEMO_MOBILES: csv('').pipe(
      z.array(
        z
          .string()
          .regex(/^(\+91)?[6-9]\d{9}$/, 'must be 10 digit Indian mobile numbers')
          .transform((v) => `+91${v.slice(-10)}`),
      ),
    ),
    // Lets DEMO_MODE use a database without "demo" in its name. Mock bookings then land in that database.
    DEMO_ALLOW_SHARED_DB: boolFlag.default(false),
    DEMO_ADMIN_EMAILS: csv('').pipe(z.array(z.string().toLowerCase().pipe(z.email()))),

    PAYMENT_PROVIDER: z.enum(['ccavenue']).optional(),
    CCAVENUE_MERCHANT_ID: optional,
    CCAVENUE_ACCESS_CODE: optional,
    CCAVENUE_WORKING_KEY: optional,
    // https://test.ccavenue.com for test keys, https://secure.ccavenue.com for live ones.
    CCAVENUE_BASE_URL: z.url({ protocol: /^https$/ }).default('https://test.ccavenue.com'),
    // Where the customer is sent after paying.
    WEB_APP_URL: z.url({ protocol: /^https?$/ }).default('http://localhost:5173'),
    PAYMENT_KEY_ID: optional,
    PAYMENT_KEY_SECRET: optional,
    PAYMENT_WEBHOOK_SECRET: optional,
    AWS_ACCESS_KEY_ID: optional,
    AWS_SECRET_ACCESS_KEY: optional,
    AWS_REGION: optional,
    AWS_S3_BUCKET: optional,
  })
  .superRefine((env, ctx) => {
    const issue = (path, message) => ctx.addIssue({ code: 'custom', path: [path], message });

    if (new Set(SECRET_KEYS.map((key) => env[key])).size !== SECRET_KEYS.length) {
      issue('JWT_REFRESH_SECRET', `${SECRET_KEYS.join(', ')} must all be different`);
    }
    if (env.OTP_DEV_MODE && env.NODE_ENV !== 'development') {
      issue('OTP_DEV_MODE', 'is allowed only when NODE_ENV=development');
    }
    if (env.COOKIE_SAMESITE === 'none' && env.NODE_ENV !== 'production') {
      issue('COOKIE_SAMESITE', '"none" requires HTTPS and is allowed only in production');
    }
    // Keeps invented bookings and shown OTPs away from real data.
    if (env.DEMO_MODE && !env.DEMO_ALLOW_SHARED_DB && !/\/\/[^/]+\/[^/?]*demo/i.test(env.MONGODB_URI)) {
      issue('MONGODB_URI', 'DEMO_MODE needs a database with "demo" in its name, for example .../twopaydb_demo');
    }
    if (env.PAYMENT_PROVIDER === 'ccavenue') {
      for (const key of ['MERCHANT_ID', 'ACCESS_CODE', 'WORKING_KEY']) {
        if (!env[`CCAVENUE_${key}`]) issue(`CCAVENUE_${key}`, 'is required when PAYMENT_PROVIDER=ccavenue');
      }
    }
    if (env.BILLPAY_PROVIDER === 'billavenue') {
      for (const key of ['ACCESS_CODE', 'WORKING_KEY', 'IV', 'INSTITUTE_ID', 'AGENT_ID']) {
        if (!env[`BILLAVENUE_${key}`]) issue(`BILLAVENUE_${key}`, 'is required when BILLPAY_PROVIDER=billavenue');
      }
    }
    if (env.FLIGHT_PROVIDER === 'tripjack' && !env.TRIPJACK_API_KEY) {
      issue('TRIPJACK_API_KEY', 'is required when FLIGHT_PROVIDER=tripjack');
    }
    if (env.SMS_PROVIDER === 'ping4sms') {
      for (const key of ['SMS_API_KEY', 'SMS_SENDER_ID']) if (!env[key]) issue(key, 'is required when SMS_PROVIDER=ping4sms');
    }
    if (env.NODE_ENV === 'production') {
      if (env.BILLPAY_PROVIDER === 'mock' && !env.DEMO_MODE) issue('BILLPAY_PROVIDER', 'the mock bill network is not allowed in production');
      if (env.SUPPLIER_PROVIDER === 'mock' && !env.DEMO_MODE) issue('SUPPLIER_PROVIDER', 'the mock supplier is not allowed in production');
      for (const key of ['SMS_PROVIDER', 'EMAIL_PROVIDER']) {
        if (env[key] === 'console') issue(key, 'the console provider is not allowed in production');
      }
    }
  })
  .transform((env) => ({ ...env, DOCS_ENABLED: env.DOCS_ENABLED ?? env.NODE_ENV !== 'production' }));

/** Parses configuration, treating blank values as unset. Error messages never include values. */
export function loadEnv(source = process.env) {
  const cleaned = Object.fromEntries(
    Object.entries(source).filter(([, value]) => value !== undefined && value.trim() !== ''),
  );
  const result = envSchema.safeParse(cleaned);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid environment configuration:\n${lines.join('\n')}`);
  }
  return result.data;
}

const UNIT_SECONDS = { s: 1, m: 60, h: 3600, d: 86400 };

export function durationSeconds(value) {
  return Number(value.slice(0, -1)) * UNIT_SECONDS[value.at(-1)];
}
