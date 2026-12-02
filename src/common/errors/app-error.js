import { ERROR_CODES } from './error-codes.js';

/** An expected failure whose code, message and details are safe to show to clients. */
export class AppError extends Error {
  constructor(code, { message, details = [], retryAfterSeconds } = {}) {
    super(message ?? ERROR_CODES[code].message);
    this.name = 'AppError';
    this.code = code;
    this.status = ERROR_CODES[code].status;
    this.details = details;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}
