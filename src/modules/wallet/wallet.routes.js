import { z } from 'zod';
import { listQuerySchema, objectId } from '../../common/validators/list-query.js';
import { defineRoute } from '../../docs/route.js';
import { requestMeta } from '../audit-logs/audit.service.js';
import { ENTRY_STATUSES, ENTRY_TYPES } from './wallet.model.js';
import { days, entryData, summaryData, toEntry } from './wallet.views.js';

const TAG = 'Admin Wallet';
// Ten crore rupees per entry: a guard against typing mistakes.
const MAX_PAISE = 10_000_000_000;

const movement = z.strictObject({
  partnerId: objectId,
  amountPaise: z.number().int().min(1).max(MAX_PAISE),
  reference: z.string().trim().min(2).max(60),
  idempotencyKey: z.string().regex(/^[\w-]{8,64}$/, 'must be 8-64 letters, numbers, hyphens or underscores'),
});
const example = {
  partnerId: '0123456789abcdef01234567',
  amountPaise: 125000,
  reference: 'INV-24060',
  idempotencyKey: '3f1c9b2e-8a41-4d0b-9c55-2f7f4f1b6a10',
};
const MOVEMENT_NOTE =
  'This records a movement on the internal retailer wallet. No bank or gateway money moves. Create one `idempotencyKey` (a UUID) when the review screen opens and reuse it on every retry: a repeat returns the first result instead of paying twice.';

export function walletRoutes({ wallet }) {
  const params = z.strictObject({ id: objectId });
  const route = (method, path, permission, summary, extra) =>
    defineRoute({ method, path, tag: TAG, summary, auth: { audience: 'admin', permission }, ...extra });

  const post = (path, type, summary, extra = {}) =>
    route('post', path, 'wallet:manage', summary, {
      description: MOVEMENT_NOTE,
      request: { body: movement },
      example,
      success: { status: 201, message: 'Transaction recorded', data: entryData },
      errors: ['NOT_FOUND', 'INVALID_STATUS_TRANSITION', 'DUPLICATE_RESOURCE'],
      handler: async ({ body, req }) => ({
        data: toEntry(await wallet.post(req.auth, { ...body, type }, requestMeta(req))),
      }),
      ...extra,
    });

  return [
    route('get', '/admin/wallet/summary', 'wallet:read', 'Wallet balance and daily trend', {
      description:
        'Covers the retailers you can see. Days are Indian calendar days. Amounts are in paise: divide by 100 to show rupees.',
      request: { query: z.strictObject({ days }) },
      success: { data: summaryData },
      handler: async ({ query, req }) => ({ data: await wallet.summary(req.auth, query.days) }),
    }),

    route('get', '/admin/wallet/transactions', 'wallet:read', 'List wallet transactions', {
      description:
        '`type=CREDIT` is the credit (and payment) history, `type=DEBIT` the debit history. `search` matches the transaction code, reference or retailer name.',
      request: {
        query: listQuerySchema(['createdAt', 'amountPaise'], {
          type: z.enum(ENTRY_TYPES).optional(),
          status: z.enum(ENTRY_STATUSES).optional(),
          partnerId: objectId.optional(),
        }),
      },
      success: { data: z.array(entryData) },
      handler: async ({ query, req }) => {
        const { items, meta } = await wallet.list(req.auth, query);
        return { data: items.map(toEntry), meta };
      },
    }),

    route('get', '/admin/wallet/transactions/:id', 'wallet:read', 'Get a transaction', {
      request: { params },
      success: { data: entryData.extend({ history: z.array(z.object({ status: z.string(), at: z.string() })) }) },
      errors: ['NOT_FOUND'],
      handler: async ({ params: { id }, req }) => {
        const data = toEntry(await wallet.get(req.auth, id));
        return { data: { ...data, history: [{ status: data.status, at: data.createdAt }] } };
      },
    }),

    post('/admin/wallet/payments', 'CREDIT', 'Make a payment to a retailer'),
    post('/admin/wallet/debits', 'DEBIT', 'Debit a retailer wallet', {
      errors: ['NOT_FOUND', 'INVALID_STATUS_TRANSITION', 'DUPLICATE_RESOURCE', 'INSUFFICIENT_BALANCE'],
    }),

    route('get', '/admin/partners/:id/wallet', 'wallet:read', 'Retailer balance and recent activity', {
      request: { params },
      success: { data: z.object({ balancePaise: z.number().int(), recent: z.array(entryData) }) },
      errors: ['NOT_FOUND'],
      handler: async ({ params: { id }, req }) => {
        const { balancePaise, recent } = await wallet.forPartner(req.auth, id);
        return { data: { balancePaise, recent: recent.map(toEntry) } };
      },
    }),
  ];
}
