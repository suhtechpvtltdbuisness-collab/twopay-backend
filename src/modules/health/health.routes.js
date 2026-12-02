import { z } from 'zod';
import { AppError } from '../../common/errors/app-error.js';
import { defineRoute } from '../../docs/route.js';

const CHECK_TIMEOUT_MS = 2000;

async function runCheck(check) {
  let timer;
  try {
    await Promise.race([
      check(),
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), CHECK_TIMEOUT_MS);
      }),
    ]);
    return 'up';
  } catch {
    return 'down';
  } finally {
    clearTimeout(timer);
  }
}

export function healthRoutes(checks) {
  return [
    defineRoute({
      method: 'get',
      path: '/health/live',
      tag: 'Health',
      summary: 'Liveness probe',
      description: 'Public. Confirms the process is serving HTTP. Does not check dependencies.',
      success: { data: z.object({ status: z.literal('ok') }) },
      handler: async () => ({ data: { status: 'ok' } }),
    }),
    defineRoute({
      method: 'get',
      path: '/health/ready',
      tag: 'Health',
      summary: 'Readiness probe',
      description:
        'Public. Returns 200 only when MongoDB responds. On 503, `error.details` lists the dependencies that are down.',
      success: { data: z.object({ status: z.literal('ok'), dependencies: z.record(z.string(), z.literal('up')) }) },
      errors: ['SERVICE_UNAVAILABLE'],
      handler: async () => {
        const results = await Promise.all(
          Object.entries(checks).map(async ([name, check]) => [name, await runCheck(check)]),
        );
        const details = results
          .filter(([, state]) => state === 'down')
          .map(([name]) => ({ field: name, message: 'down' }));
        if (details.length) throw new AppError('SERVICE_UNAVAILABLE', { details });
        return { data: { status: 'ok', dependencies: Object.fromEntries(results) } };
      },
    }),
  ];
}
