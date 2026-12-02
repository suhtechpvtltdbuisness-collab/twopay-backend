import cookieParser from 'cookie-parser';
import express from 'express';
import helmet from 'helmet';
import swaggerUi from 'swagger-ui-express';
import { errorHandler, notFound } from './common/middleware/error-handler.js';
import { requestLogger } from './common/middleware/request-logger.js';
import { sanitizeInput } from './common/middleware/sanitize-input.js';
import { corsMiddleware, createRateLimiter } from './common/middleware/security.js';
import { buildOpenApiDocument } from './docs/openapi.js';
import { buildRouter } from './docs/route.js';

export function createApp({ env, logger, store, routes, guards }) {
  const app = express();
  app.set('trust proxy', env.TRUST_PROXY);
  app.disable('x-powered-by');

  app.use(requestLogger(logger));
  app.use(helmet());
  app.use(corsMiddleware(env));

  if (env.DOCS_ENABLED) {
    const document = buildOpenApiDocument(routes, env.API_BASE_URL);
    app.get('/api/v1/openapi.json', (_req, res) => {
      res.json(document);
    });
    app.use('/api/v1/docs', swaggerUi.serve, swaggerUi.setup(document));
  }

  // Health probes are not rate limited, so orchestrators are never throttled.
  const limiter = createRateLimiter(store, {
    name: 'global',
    windowSeconds: env.RATE_LIMIT_WINDOW_SECONDS,
    max: env.RATE_LIMIT_MAX,
    failOpen: true,
  });
  app.use((req, res, next) => (req.path.startsWith('/api/v1/health/') ? next() : limiter(req, res, next)));

  // Phase 4: payment webhooks need the raw body, so mount them here, before the JSON parser.
  app.use(express.json({ limit: env.REQUEST_BODY_LIMIT }));
  // Only refresh tokens travel in cookies. SameSite plus the CORS origin check guard against CSRF.
  app.use(cookieParser());
  app.use(sanitizeInput);
  app.use('/api/v1', buildRouter(routes, guards));

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
