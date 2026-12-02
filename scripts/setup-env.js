/** Creates .env from .env.example with fresh random secrets. Never overwrites an existing .env. */
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const content = readFileSync('.env.example', 'utf8').replace(
  /^(JWT_ACCESS_SECRET|JWT_REFRESH_SECRET|OTP_HASH_SECRET)=$/gm,
  (_line, key) => `${key}=${randomBytes(48).toString('base64url')}`,
);

try {
  writeFileSync('.env', content, { flag: 'wx', mode: 0o600 });
  console.log('Created .env with new secrets.');
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  console.log('.env already exists; left unchanged.');
}
