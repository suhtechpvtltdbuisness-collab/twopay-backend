import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

/** For high-entropy values (tokens). Low-entropy values such as OTPs must use hmac(). */
export const sha256 = (value) => createHash('sha256').update(value).digest('hex');

export const hmac = (secret, value) => createHmac('sha256', secret).update(value).digest('hex');

export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');

export const randomDigits = (length) => String(randomInt(0, 10 ** length)).padStart(length, '0');

export function safeEqual(a, b) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
