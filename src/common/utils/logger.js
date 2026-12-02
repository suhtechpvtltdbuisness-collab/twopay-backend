import pino from 'pino';

const SENSITIVE_KEYS = [
  'password',
  'newPassword',
  'currentPassword',
  'passwordHash',
  'otp',
  'devOtp',
  'otpHash',
  'captcha',
  'captchaAnswer',
  'token',
  'tokenHash',
  'resetToken',
  'accessToken',
  'refreshToken',
  'apiKey',
  'secret',
  'authorization',
  'cookie',
  'accountNumber',
  'cardNumber',
  'cvv',
];

// pino wildcards match one level each, so cover the root and two levels of nesting.
const REDACT_PATHS = SENSITIVE_KEYS.flatMap((key) => [key, `*.${key}`, `*.*.${key}`]);

export function createLogger(env, destination) {
  const options = { level: env.LOG_LEVEL, redact: { paths: REDACT_PATHS, censor: '[REDACTED]' } };
  if (destination) return pino(options, destination);
  if (env.NODE_ENV === 'development') {
    return pino({ ...options, transport: { target: 'pino-pretty', options: { colorize: true } } });
  }
  return pino(options);
}
