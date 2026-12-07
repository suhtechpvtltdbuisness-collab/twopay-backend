/** npm run seed            roles, permissions and the first super admin
 *  npm run seed -- --demo-partner   also a development-only B2B partner */
import { existsSync } from 'node:fs';
import { loadEnv } from '../src/config/env.js';
import { createLogger } from '../src/common/utils/logger.js';
import { connectMongo, disconnectMongo, ensureIndexes } from '../src/database/mongo.js';
import { seedAccessControl, seedDemoPartner, seedRecordCodes, seedSuperAdmin } from '../src/seed/seed.js';

if (existsSync('.env')) process.loadEnvFile('.env');
const env = loadEnv();
const demoPartner = process.argv.includes('--demo-partner');
if (demoPartner && env.NODE_ENV === 'production') {
  console.error('--demo-partner is not allowed in production.');
  process.exit(1);
}

await connectMongo(env.MONGODB_URI, createLogger({ ...env, LOG_LEVEL: 'warn' }));
try {
  await ensureIndexes();
  await seedAccessControl();
  console.log('Permissions and system roles are up to date.');
  await seedRecordCodes();

  const report = (label, result) => {
    console.log(`${label}: ${result.created ? 'created' : 'already exists'} (${result.email ?? result.username})`);
    if (result.generatedPassword) console.log(`  Password, shown only once: ${result.generatedPassword}`);
  };

  if (process.env.SEED_SUPERADMIN_EMAIL) {
    report(
      'Super admin',
      await seedSuperAdmin({
        email: process.env.SEED_SUPERADMIN_EMAIL,
        password: process.env.SEED_SUPERADMIN_PASSWORD,
        mobile: process.env.SEED_SUPERADMIN_MOBILE,
      }),
    );
  } else {
    console.log('SEED_SUPERADMIN_EMAIL is not set: no super admin was created.');
  }
  if (demoPartner) report('Demo partner', await seedDemoPartner());
} finally {
  await disconnectMongo();
}
