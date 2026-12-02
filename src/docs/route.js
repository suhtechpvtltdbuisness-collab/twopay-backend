import { Router } from 'express';
import { AppError } from '../common/errors/app-error.js';
import { zodDetails } from '../common/middleware/error-handler.js';
import { sendSuccess } from '../common/utils/response.js';

/**
 * A route is declared once. The same declaration drives authentication, permission checks,
 * validation and the OpenAPI document, so they cannot drift apart.
 *
 * @typedef {object} Route
 * @property {'get'|'post'|'put'|'patch'|'delete'} method
 * @property {string} path               Express path relative to /api/v1
 * @property {string} tag
 * @property {string} summary
 * @property {string} [description]      Frontend integration notes
 * @property {{audience: 'admin'|'b2b'|'b2c', permission?: string}} [auth]  Omit for public routes
 * @property {{body?: object, query?: object, params?: object}} [request]   Zod schemas
 * @property {object} [example]          Example request body
 * @property {{status?: number, message?: string, data: object}} success    `data` is a Zod schema
 * @property {string[]} [errors]         Route specific error codes
 * @property {Function[]} [middleware]   Runs before authentication, e.g. rate limiting
 * @property {Function} handler          ({body, query, params, req, res}) => ({data, meta?})
 */

/** @param {Route} route */
export const defineRoute = (route) => route;

function validate(route, req) {
  const details = [];
  const parsed = {};
  for (const source of ['params', 'query', 'body']) {
    const schema = route.request?.[source];
    if (!schema) continue;
    const result = schema.safeParse(req[source] ?? {});
    if (result.success) parsed[source] = result.data;
    else details.push(...zodDetails(result.error, source));
  }
  if (details.length) throw new AppError('VALIDATION_ERROR', { details });
  return parsed;
}

function guardsFor(route, guards) {
  if (!route.auth) return [];
  const chain = [guards.authenticate(route.auth.audience)];
  if (route.auth.permission) chain.push(guards.requirePermission(route.auth.permission));
  return chain;
}

export function buildRouter(routes, guards) {
  const router = Router();
  for (const route of routes) {
    router[route.method](route.path, ...(route.middleware ?? []), ...guardsFor(route, guards), async (req, res) => {
      // Responses can carry tokens and personal data, so nothing may cache them.
      res.setHeader('Cache-Control', 'no-store');
      const input = validate(route, req);
      const result = await route.handler({ ...input, req, res });
      sendSuccess(res, result.data, {
        status: route.success.status,
        message: route.success.message,
        meta: result.meta,
      });
    });
  }
  return router;
}
