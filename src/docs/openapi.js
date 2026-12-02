import { z } from 'zod';
import { ERROR_CODES } from '../common/errors/error-codes.js';

const SECURITY_SCHEME = { admin: 'adminAuth', b2b: 'b2bAuth', b2c: 'b2cAuth' };

export function jsonSchema(schema, io) {
  const { $schema, ...rest } = z.toJSONSchema(schema, { io, target: 'draft-2020-12' });
  return rest;
}

function parameters(schema, location) {
  if (!schema) return [];
  const json = jsonSchema(schema, 'input');
  return Object.entries(json.properties ?? {}).map(([name, property]) => ({
    name,
    in: location,
    required: location === 'path' || (json.required ?? []).includes(name),
    schema: property,
  }));
}

const jsonContent = (schema, example) => ({
  'application/json': { schema, ...(example === undefined ? {} : { example }) },
});

function errorResponses(codes) {
  const byStatus = new Map();
  for (const code of new Set(codes)) {
    const { status } = ERROR_CODES[code];
    byStatus.set(status, [...(byStatus.get(status) ?? []), code]);
  }
  return Object.fromEntries(
    [...byStatus]
      .sort(([a], [b]) => a - b)
      .map(([status, list]) => [
        String(status),
        {
          description: list.map((c) => `\`${c}\`: ${ERROR_CODES[c].message}`).join('<br>'),
          content: jsonContent(
            { $ref: '#/components/schemas/ErrorResponse' },
            { success: false, message: ERROR_CODES[list[0]].message, error: { code: list[0], details: [] } },
          ),
        },
      ]),
  );
}

function errorCodesFor(route) {
  const codes = ['INTERNAL_ERROR', ...(route.errors ?? [])];
  // Health probes are exempt from rate limiting (see app.js).
  if (!route.path.startsWith('/health/')) codes.push('RATE_LIMITED');
  if (route.auth) codes.push('AUTH_REQUIRED', 'INVALID_TOKEN', 'TOKEN_EXPIRED', 'SESSION_REVOKED', 'ACCOUNT_DISABLED');
  if (route.auth?.permission) codes.push('FORBIDDEN');
  if (route.request) codes.push('VALIDATION_ERROR');
  if (route.request?.body) codes.push('INVALID_JSON', 'UNSAFE_INPUT', 'PAYLOAD_TOO_LARGE');
  return codes;
}

function operation(route) {
  const { request, success, auth } = route;
  return {
    tags: [route.tag],
    summary: route.summary,
    ...(route.description ? { description: route.description } : {}),
    security: auth ? [{ [SECURITY_SCHEME[auth.audience]]: [] }] : [],
    ...(auth?.permission ? { 'x-required-permission': auth.permission } : {}),
    parameters: [...parameters(request?.params, 'path'), ...parameters(request?.query, 'query')],
    ...(request?.body
      ? { requestBody: { required: true, content: jsonContent(jsonSchema(request.body, 'input'), route.example) } }
      : {}),
    responses: {
      [String(success.status ?? 200)]: {
        description: success.message ?? 'Request completed successfully',
        content: jsonContent({
          type: 'object',
          required: ['success', 'message', 'data', 'meta'],
          properties: {
            success: { const: true },
            message: { type: 'string' },
            data: jsonSchema(success.data, 'output'),
            meta: { anyOf: [{ $ref: '#/components/schemas/PaginationMeta' }, { type: 'null' }] },
          },
        }),
      },
      ...errorResponses(errorCodesFor(route)),
    },
  };
}

export function buildOpenApiDocument(routes, serverUrl) {
  const paths = {};
  for (const route of routes) {
    const path = `/api/v1${route.path.replace(/:(\w+)/g, '{$1}')}`;
    paths[path] = { ...paths[path], [route.method]: operation(route) };
  }
  const bearer = (description) => ({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description });
  return {
    openapi: '3.1.0',
    info: {
      title: 'TwoPay-like Platform API',
      version: '0.3.0',
      description: 'REST API for the B2B partner, B2C customer and admin applications.',
    },
    servers: [{ url: serverUrl }],
    paths,
    components: {
      securitySchemes: {
        adminAuth: bearer('Access token from /admin/auth'),
        b2bAuth: bearer('Access token from /b2b/auth'),
        b2cAuth: bearer('Access token from /b2c/auth'),
      },
      schemas: {
        PaginationMeta: {
          type: 'object',
          required: ['page', 'limit', 'total', 'totalPages'],
          properties: {
            page: { type: 'integer' },
            limit: { type: 'integer' },
            total: { type: 'integer' },
            totalPages: { type: 'integer' },
          },
        },
        ErrorResponse: {
          type: 'object',
          required: ['success', 'message', 'error'],
          properties: {
            success: { const: false },
            message: { type: 'string' },
            error: {
              type: 'object',
              required: ['code', 'details'],
              properties: {
                code: { type: 'string', enum: Object.keys(ERROR_CODES) },
                details: {
                  type: 'array',
                  items: {
                    type: 'object',
                    required: ['field', 'message'],
                    properties: { field: { type: 'string' }, message: { type: 'string' } },
                  },
                },
              },
            },
          },
        },
      },
    },
  };
}
