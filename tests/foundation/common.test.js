import { readFileSync } from 'node:fs';
import { Writable } from 'node:stream';
import mongoose from 'mongoose';
import { z } from 'zod';
import { escapeRegex } from '../../src/common/utils/escape-regex.js';
import { createLogger } from '../../src/common/utils/logger.js';
import { paginationMeta } from '../../src/common/utils/response.js';
import { listQuerySchema } from '../../src/common/validators/list-query.js';
import { connectMongo, disconnectMongo } from '../../src/database/mongo.js';
import { generateDocs } from '../../src/docs/generate.js';
import { testEnv } from '../helpers/test-env.js';

const documents = generateDocs();

describe('list query', () => {
  const schema = listQuerySchema(['createdAt', 'name'], { status: z.enum(['PENDING']).optional() });

  it('coerces and defaults', () => {
    expect(schema.parse({ page: '2', status: 'PENDING' })).toMatchObject({
      page: 2,
      limit: 20,
      sortBy: 'createdAt',
      sortOrder: 'desc',
      status: 'PENDING',
    });
  });

  it.each([
    { limit: '1000' },
    { sortBy: 'passwordHash' },
    { unknown: 'x' },
    { from: '2026-02-01T00:00:00Z', to: '2026-01-01T00:00:00Z' },
  ])('rejects %j', (query) => {
    expect(schema.safeParse(query).success).toBe(false);
  });

  it('computes pagination metadata', () => {
    expect(paginationMeta(1, 20, 41).totalPages).toBe(3);
  });

  it('escapes regex metacharacters', () => {
    expect(new RegExp(escapeRegex('a.*(b)')).test('a.*(b)')).toBe(true);
    expect(new RegExp(escapeRegex('.*')).test('anything')).toBe(false);
  });
});

describe('logger', () => {
  it('redacts secrets at several depths', () => {
    let output = '';
    const sink = new Writable({
      write(chunk, _encoding, done) {
        output += chunk.toString();
        done();
      },
    });
    const logger = createLogger({ LOG_LEVEL: 'info', NODE_ENV: 'test' }, sink);
    logger.info({ password: 'p1', body: { otp: '482913' }, req: { headers: { authorization: 'Bearer abc' } } });
    expect(output).not.toMatch(/p1"|482913|Bearer abc/);
    expect(output).toContain('[REDACTED]');
  });
});

describe('database', () => {
  afterAll(() => disconnectMongo());

  it('supports a committed and an aborted transaction', async () => {
    const env = testEnv();
    await connectMongo(env.MONGODB_URI, createLogger(env));
    const items = mongoose.connection.db.collection('tx_probe');
    await items.deleteMany({});

    await mongoose.connection.transaction(async (session) => {
      await items.insertOne({ n: 1 }, { session });
    });
    await expect(
      mongoose.connection.transaction(async (session) => {
        await items.insertOne({ n: 2 }, { session });
        throw new Error('abort');
      }),
    ).rejects.toThrow('abort');

    expect(await items.countDocuments()).toBe(1);
  });
});

describe('generated documentation', () => {
  it.each(Object.keys(documents))('%s is up to date (run npm run docs:generate)', (file) => {
    expect(readFileSync(file, 'utf8')).toBe(documents[file]);
  });

  const openapi = JSON.parse(documents['docs/openapi.json']);

  it.each([
    ...['login', 'logout', 'refresh-token', 'me', 'captcha', 'captcha/verify', 'forgot-password', 'reset-password'].map(
      (p) => `/api/v1/b2b/auth/${p}`,
    ),
    ...['send-otp', 'verify-otp', 'resend-otp', 'refresh-token', 'logout', 'me'].map((p) => `/api/v1/b2c/auth/${p}`),
    ...['login', 'logout', 'refresh-token', 'me', 'captcha', 'captcha/verify', 'verify-otp', 'forgot-password', 'reset-password'].map(
      (p) => `/api/v1/admin/auth/${p}`,
    ),
  ])('documents the specified endpoint %s', (path) => {
    expect(openapi.paths[path]).toBeDefined();
  });

  it.each([
    'post /api/v1/b2b/partner-inquiries',
    'get /api/v1/b2b/partner-inquiries/status',
    'get /api/v1/admin/partner-inquiries',
    'get /api/v1/admin/partner-inquiries/{id}',
    'patch /api/v1/admin/partner-inquiries/{id}/status',
    'post /api/v1/admin/partners/{id}/approve',
    'post /api/v1/admin/partners/{id}/reject',
  ])('documents the specified operation %s', (operation) => {
    const [method, path] = operation.split(' ');
    expect(openapi.paths[path]?.[method]).toBeDefined();
  });

  const collection = JSON.parse(documents['postman/twopay.postman_collection.json']);
  const requests = collection.item.flatMap((panel) => panel.item.flatMap((folder) => folder.item));

  it('puts every operation in the Postman collection', () => {
    const operations = Object.values(openapi.paths).flatMap((methods) => Object.keys(methods));
    expect(requests).toHaveLength(operations.length);
    for (const item of requests) expect(item.response).toEqual([]);
  });

  it('declares every Postman variable and fills every path id', () => {
    const declared = new Set(collection.variable.map((v) => v.key));
    for (const [, name] of JSON.stringify(collection.item).matchAll(/\{\{(\w+)\}\}/g)) {
      expect(declared).toContain(name);
    }
    for (const item of requests) {
      for (const variable of item.request.url.variable ?? []) expect(variable.value).toMatch(/^\{\{\w+\}\}$/);
    }
  });

  it('ships no password, token or secret in the collection', () => {
    for (const { key, value } of collection.variable) {
      if (/password|token|secret|otp|answer/i.test(key)) expect([key, value]).toEqual([key, '']);
    }
  });

  it('protects every admin route outside the public auth endpoints', () => {
    const open = ['captcha', 'captcha/verify', 'login', 'verify-otp', 'logout', 'refresh-token', 'forgot-password', 'reset-password'].map(
      (p) => `/api/v1/admin/auth/${p}`,
    );
    for (const [path, methods] of Object.entries(openapi.paths)) {
      if (!path.startsWith('/api/v1/admin/') || open.includes(path)) continue;
      for (const operation of Object.values(methods)) {
        expect([path, operation.security]).toEqual([path, [{ adminAuth: [] }]]);
        if (!path.startsWith('/api/v1/admin/auth/')) expect(operation['x-required-permission']).toBeDefined();
      }
    }
  });
});
