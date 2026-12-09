/**
 * Checks the BillAvenue connection with the settings in .env: lists billers, and for those
 * that have plans, fetches them. Prints counts and a few plans, never any key.
 *
 *   npm run billpay:check                      uses BILLAVENUE_BILLER_IDS from .env
 *   npm run billpay:check -- ID1,ID2           checks these biller ids instead
 *
 * Biller Info is limited to 15 calls a day, so run this sparingly. Nothing is saved.
 */
import { existsSync } from 'node:fs';
import { loadEnv } from '../src/config/env.js';
import { createLogger } from '../src/common/utils/logger.js';
import { createBillAvenue } from '../src/integrations/billpay/billavenue.js';

if (existsSync('.env')) process.loadEnvFile('.env');
const overrides = process.argv[2] ? { BILLAVENUE_BILLER_IDS: process.argv[2] } : {};
const env = loadEnv({ ...process.env, ...overrides });

if ((env.BILLPAY_PROVIDER ?? env.SUPPLIER_PROVIDER) !== 'billavenue') {
  console.error('BILLPAY_PROVIDER is not "billavenue" in .env, so there is nothing to check.');
  process.exit(1);
}

const billpay = createBillAvenue(env, {
  logger: createLogger({ ...env, LOG_LEVEL: 'warn' }),
  // Nothing is saved, and the two-hour guard is skipped for this one manual call.
  cache: { read: async () => null, write: async () => {}, claimSync: async () => true },
});

console.log(`Server: ${new URL(env.BILLAVENUE_BASE_URL).host} (${billpay.isSandbox ? 'staging' : 'LIVE'})`);
try {
  const billers = await billpay.billers();
  console.log(`Billers returned: ${billers.length}`);
  for (const b of billers) {
    console.log(`- ${b.id} | ${b.categoryName} | ${b.name} | plans: ${b.hasPlans ? 'yes' : 'no'}`);
    if (!b.hasPlans) continue;
    const plans = await billpay.plans(b.id);
    console.log(`    ${plans.length} plans; categories: ${[...new Set(plans.map((p) => p.category))].join(', ') || '-'}`);
    for (const p of plans.slice(0, 3)) console.log(`    Rs ${p.amountPaise / 100} | ${p.category} | ${p.description}`);
  }
} catch (error) {
  console.error(`Failed: ${error.message}`);
  console.error('Usual causes: wrong key or IV, the server IP is not whitelisted, or a biller id BillAvenue does not know.');
  process.exit(1);
}
