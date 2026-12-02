import argon2 from 'argon2';
import { randomToken } from '../common/utils/crypto.js';

let dummyHash;

export const hashPassword = (password) => argon2.hash(password, { type: argon2.argon2id });

/** Does comparable work when the account does not exist, so timing does not reveal it. */
export async function verifyPassword(hash, password) {
  if (hash) return argon2.verify(hash, password);
  dummyHash ??= hashPassword(randomToken());
  await argon2.verify(await dummyHash, password);
  return false;
}
