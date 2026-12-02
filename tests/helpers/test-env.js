import { loadEnv } from '../../src/config/env.js';

/** Isolated configuration for tests. */
export function testEnv(overrides = {}) {
  return loadEnv({
    NODE_ENV: 'test',
    PORT: '0',
    API_BASE_URL: 'http://localhost:4000',
    LOG_LEVEL: 'silent',
    CORS_ALLOWED_ORIGINS: 'http://allowed.test',
    MONGODB_URI: process.env.TEST_MONGODB_URI ?? 'mongodb://127.0.0.1:1/unused',
    JWT_ACCESS_SECRET: 'test-access-secret-0123456789-abcdefgh',
    JWT_REFRESH_SECRET: 'test-refresh-secret-0123456789-abcdefg',
    OTP_HASH_SECRET: 'test-otp-hash-secret-0123456789-abcdef',
    AUTH_RATE_LIMIT_MAX: '1000',
    RATE_LIMIT_MAX: '10000',
    INQUIRY_RATE_LIMIT_PER_HOUR: '1000',
    ...overrides,
  });
}
