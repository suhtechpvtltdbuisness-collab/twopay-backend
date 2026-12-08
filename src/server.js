import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { createLogger } from './common/utils/logger.js';
import { createContainer } from './container.js';
import { connectMongo, disconnectMongo, ensureIndexes, pingMongo } from './database/mongo.js';
import { apiRoutes } from './routes.js';

const SHUTDOWN_TIMEOUT_MS = 10_000;

async function main() {
  // Real environment variables take precedence over .env values.
  if (existsSync('.env')) process.loadEnvFile('.env');
  const env = loadEnv();
  const logger = createLogger(env);

  await connectMongo(env.MONGODB_URI, logger);

  const container = createContainer({ env, logger });
  const routes = apiRoutes(container, { healthChecks: { mongodb: pingMongo } });
  await ensureIndexes();
  if (!env.SMS_PROVIDER) logger.warn('No SMS provider: OTP login will answer 503');
  if (!env.EMAIL_PROVIDER) logger.warn('No email provider: forgot password will answer 503');

  const server = createServer(createApp({ env, logger, store: container.store, routes, guards: container.guards, payments: container.payments }));
  server.on('error', (err) => {
    logger.fatal({ err }, 'HTTP server failed');
    process.exit(1);
  });
  server.listen(env.PORT, () => logger.info(`Listening on port ${env.PORT}`));

  let stopping = false;
  const shutdown = (signal) => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal }, 'Shutting down');
    setTimeout(() => process.exit(1), SHUTDOWN_TIMEOUT_MS).unref();
    server.close(async () => {
      await Promise.allSettled([disconnectMongo()]);
      process.exit(0);
    });
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((error) => {
  // The logger may not exist yet, for example when configuration is invalid.
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
