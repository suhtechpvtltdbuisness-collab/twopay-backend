import { z } from 'zod';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { createLogger } from '../../src/common/utils/logger.js';
import { defineRoute } from '../../src/docs/route.js';
import { apiRoutes } from '../../src/routes.js';
import { buildTestApp, connectTestDependencies, disconnectTestDependencies } from '../helpers/test-app.js';

beforeAll(connectTestDependencies);
afterAll(disconnectTestDependencies);

/** Test-only routes that exercise the shared pipeline. */
const probeRoutes = [
  defineRoute({
    method: 'post',
    path: '/test/echo',
    tag: 'Test',
    summary: 'Echo',
    request: { body: z.strictObject({ name: z.string().min(2) }) },
    success: { status: 201, data: z.object({ name: z.string() }) },
    handler: async ({ body }) => ({ data: body }),
  }),
  defineRoute({
    method: 'get',
    path: '/test/crash',
    tag: 'Test',
    summary: 'Crash',
    success: { data: z.null() },
    handler: async () => {
      throw new Error('database password is hunter2');
    },
  }),
];

function buildApp(envOverrides = {}, healthChecks) {
  const { env, store, container } = buildTestApp({ env: envOverrides });
  const routes = [
    ...apiRoutes(container, { healthChecks: healthChecks ?? {} }),
    ...probeRoutes,
  ];
  return createApp({ env, logger: createLogger(env), store, routes, guards: container.guards });
}

describe('health', () => {
  it('reports liveness with the success envelope', async () => {
    const res = await request(buildApp()).get('/api/v1/health/live').expect(200);
    expect(res.body).toEqual({
      success: true,
      message: 'Request completed successfully',
      data: { status: 'ok' },
      meta: null,
    });
  });

  it('reports ready against real MongoDB', async () => {
    const res = await buildTestApp().api().get('/api/v1/health/ready').expect(200);
    expect(res.body.data.dependencies).toEqual({ mongodb: 'up' });
  });

  it('returns 503 naming the dependency that is down', async () => {
    const app = buildApp({}, { mongodb: () => Promise.reject(new Error('secret detail')) });
    const res = await request(app).get('/api/v1/health/ready').expect(503);
    expect(res.body.error).toEqual({ code: 'SERVICE_UNAVAILABLE', details: [{ field: 'mongodb', message: 'down' }] });
  });
});

describe('request pipeline', () => {
  it('validates and answers with the route status', async () => {
    const res = await request(buildApp()).post('/api/v1/test/echo').send({ name: 'Asha' }).expect(201);
    expect(res.body.data).toEqual({ name: 'Asha' });
  });

  it('returns field-level validation errors', async () => {
    const res = await request(buildApp()).post('/api/v1/test/echo').send({ name: 'A' }).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details[0].field).toBe('body.name');
  });

  it('rejects unknown fields such as a client-supplied role', async () => {
    const res = await request(buildApp()).post('/api/v1/test/echo').send({ name: 'Asha', role: 'SUPER_ADMIN' });
    expect(res.status).toBe(400);
  });

  it.each([{ name: { $ne: null } }, { 'a.b': 1 }, JSON.parse('{"__proto__": {"admin": true}}')])(
    'rejects unsafe keys %j',
    async (payload) => {
      const res = await request(buildApp())
        .post('/api/v1/test/echo')
        .set('Content-Type', 'application/json')
        .send(JSON.stringify(payload))
        .expect(400);
      expect(res.body.error.code).toBe('UNSAFE_INPUT');
    },
  );

  it('handles malformed JSON', async () => {
    const res = await request(buildApp())
      .post('/api/v1/test/echo')
      .set('Content-Type', 'application/json')
      .send('{"name":')
      .expect(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });

  it('enforces the body size limit', async () => {
    const res = await request(buildApp({ REQUEST_BODY_LIMIT: '1kb' }))
      .post('/api/v1/test/echo')
      .send({ name: 'a'.repeat(2000) })
      .expect(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('hides internal error details', async () => {
    const res = await request(buildApp()).get('/api/v1/test/crash').expect(500);
    expect(res.body.error.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(res.body)).not.toContain('hunter2');
  });

  it('uses the error envelope for unknown routes', async () => {
    const res = await request(buildApp()).get('/api/v1/nope').expect(404);
    expect(res.body.error.code).toBe('ROUTE_NOT_FOUND');
  });
});

describe('security controls', () => {
  it('sets security headers and a request id', async () => {
    const res = await request(buildApp()).get('/api/v1/health/live');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['strict-transport-security']).toBeDefined();
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-request-id']).toMatch(/^[\w-]{8,64}$/);
  });

  it('allows listed origins and refuses others', async () => {
    const app = buildApp();
    const ok = await request(app).get('/api/v1/health/live').set('Origin', 'http://allowed.test').expect(200);
    expect(ok.headers['access-control-allow-origin']).toBe('http://allowed.test');

    const denied = await request(app).get('/api/v1/health/live').set('Origin', 'http://evil.test').expect(403);
    expect(denied.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('rate limits through MongoDB but leaves health probes alone', async () => {
    const app = buildApp({ RATE_LIMIT_MAX: '2' });
    await request(app).get('/api/v1/nope').expect(404);
    await request(app).get('/api/v1/nope').expect(404);
    const limited = await request(app).get('/api/v1/nope').expect(429);
    expect(limited.body.error.code).toBe('RATE_LIMITED');
    expect(limited.headers['retry-after']).toBeDefined();
    await request(app).get('/api/v1/health/live').expect(200);
  });

  it('serves OpenAPI 3.1 only when documentation is enabled', async () => {
    const on = await request(buildApp()).get('/api/v1/openapi.json').expect(200);
    expect(on.body.openapi).toBe('3.1.0');
    expect(on.body.paths['/api/v1/health/ready']).toBeDefined();
    await request(buildApp({ DOCS_ENABLED: 'false' })).get('/api/v1/openapi.json').expect(404);
  });
});
