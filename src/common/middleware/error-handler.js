import { AppError } from '../errors/app-error.js';
import { ERROR_CODES } from '../errors/error-codes.js';
import { sendError } from '../utils/response.js';

export const notFound = (_req, _res, next) => next(new AppError('ROUTE_NOT_FOUND'));

export function zodDetails(error, source) {
  return error.issues.map((issue) => ({
    field: [source, ...issue.path.map(String)].join('.'),
    message: issue.message,
  }));
}

/** Maps framework and database errors to safe API errors; anything unknown stays opaque. */
function toAppError(error) {
  if (error instanceof AppError) return error;
  const e = error ?? {};

  if (e.type === 'entity.parse.failed') return new AppError('INVALID_JSON');
  if (e.type === 'entity.too.large') return new AppError('PAYLOAD_TOO_LARGE');
  if (e.code === 11000) {
    // Report which field collided, never the value.
    const details = Object.keys(e.keyValue ?? {}).map((field) => ({ field, message: 'already exists' }));
    return new AppError('DUPLICATE_RESOURCE', { details });
  }
  if (typeof e.status === 'number' && e.status >= 400 && e.status < 500) return new AppError('BAD_REQUEST');
  return null;
}

export function errorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);

  const appError = toAppError(error);
  if (appError) {
    if (appError.retryAfterSeconds) res.setHeader('Retry-After', String(appError.retryAfterSeconds));
    return sendError(res, appError.status, appError.code, appError.message, appError.details);
  }
  req.log.error({ err: error }, 'Unhandled error');
  sendError(res, 500, 'INTERNAL_ERROR', ERROR_CODES.INTERNAL_ERROR.message);
}
