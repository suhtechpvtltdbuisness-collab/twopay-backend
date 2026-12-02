import { AppError } from '../errors/app-error.js';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_DEPTH = 10;

function isSafe(value, depth = 0) {
  if (value === null || typeof value !== 'object') return true;
  if (depth > MAX_DEPTH) return false;
  return Object.entries(value).every(
    ([key, child]) =>
      !key.startsWith('$') && !key.includes('.') && !FORBIDDEN_KEYS.has(key) && isSafe(child, depth + 1),
  );
}

/** Rejects MongoDB operator injection and prototype pollution keys instead of silently editing input. */
export function sanitizeInput(req, _res, next) {
  if (isSafe(req.body) && isSafe(req.query)) return next();
  next(new AppError('UNSAFE_INPUT'));
}
