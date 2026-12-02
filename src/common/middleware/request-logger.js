import { randomUUID } from 'node:crypto';
import { pinoHttp } from 'pino-http';

const SAFE_REQUEST_ID = /^[\w-]{8,64}$/;

/** Assigns X-Request-Id and logs one line per request. Headers, bodies and query strings are never logged. */
export function requestLogger(logger) {
  return pinoHttp({
    logger,
    genReqId(req, res) {
      const incoming = req.headers['x-request-id'];
      const id = typeof incoming === 'string' && SAFE_REQUEST_ID.test(incoming) ? incoming : randomUUID();
      res.setHeader('X-Request-Id', id);
      return id;
    },
    serializers: {
      req: (req) => ({ id: req.id, method: req.method, path: req.url.split('?')[0] }),
      res: (res) => ({ statusCode: res.statusCode }),
    },
  });
}
