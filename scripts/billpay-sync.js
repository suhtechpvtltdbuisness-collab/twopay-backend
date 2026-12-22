/**
 * Loads the biller catalogue from BillAvenue and SAVES it in the database, so the bill APIs can list billers.
 * Run it on the server whose IP BillAvenue whitelisted (Railway console):
 *
 *   npm run billpay:sync
 *
 * It clears the two-hour retry guard first. Biller Info allows only 15 calls a day, so run it sparingly.
 * Prints counts per category, never any key.
 */
import { existsSync } from 'node:fs';
import { loadEnv } from '../src/config/env.js';
import { createLogger } from '../src/common/utils/logger.js';
import { createBillAvenue } from '../src/integrations/billpay/billavenue.js';
import { createCatalogueCache } from '../src/modules/bills/catalogue-cache.js';
import { connectMongo, disconnectMongo } from '../src/database/mongo.js';
import { createStore } from '../src/database/store.js';

if (existsSync('.env')) process.loadEnvFile('.env');
const env = loadEnv();
if ((env.BILLPAY_PROVIDER ?? env.SUPPLIER_PROVIDER) !== 'billavenue') {
  console.error('BILLPAY_PROVIDER is not "billavenue", so there is nothing to sync.');
  process.exit(1);
}

const logger = createLogger({ ...env, LOG_LEVEL: 'warn' });
await connectMongo(env.MONGODB_URI, logger);
let failed = false;
try {
  const store = createStore();
  await store.del('billers:sync');
  const billpay = createBillAvenue(env, { logger, cache: createCatalogueCache(store) });
  console.log(`Server: ${new URL(env.BILLAVENUE_BASE_URL).host} (${billpay.isSandbox ? 'staging' : 'LIVE'})`);
  console.log(`Asking for ${env.BILLAVENUE_BILLER_IDS.length} biller ids`);
  const billers = await billpay.billers();
  const byCategory = new Map();
  for (const b of billers) byCategory.set(b.categoryName?.trim() || b.category, (byCategory.get(b.categoryName?.trim() || b.category) ?? 0) + 1);
  console.log(`Saved ${billers.length} billers`);
  for (const [name, count] of byCategory) console.log(`- ${name}: ${count}`);
  if (!billers.length) console.log('BillAvenue answered, but with no billers for these ids.');
} catch (error) {
  failed = true;
  console.error(`Failed: ${error.message}`);
  console.error('Usual causes: the server IP is not whitelisted by BillAvenue, a wrong key or IV, or the 15 calls a day are used up.');
} finally {
  await disconnectMongo();
}
process.exit(failed ? 1 : 0);
