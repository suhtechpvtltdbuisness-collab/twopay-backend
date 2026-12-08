import { z } from 'zod';
import { objectId } from '../../common/validators/list-query.js';
import { defineRoute } from '../../docs/route.js';

export function paymentRoutes({ payments, limit }) {
  return [
    defineRoute({
      method: 'post',
      path: '/b2c/orders/:id/pay',
      tag: 'B2C Payments',
      summary: 'Pay an order with CCAvenue',
      description:
        'Returns a form. Submit `fields` to `action` with a normal HTML POST (not fetch). CCAvenue sends the customer back to the order or bill receipt with `?payment=success|failed|refund`. Always read the order status from the API; do not trust the query string.',
      auth: { audience: 'b2c' },
      middleware: [limit('pay', 2)],
      request: { params: z.strictObject({ id: objectId }) },
      success: { data: z.object({ action: z.string(), fields: z.record(z.string(), z.string()) }) },
      errors: ['NOT_FOUND', 'INVALID_STATUS_TRANSITION', 'SERVICE_UNAVAILABLE'],
      handler: async ({ params: { id }, req }) => ({ data: await payments.start(req.auth.account, id) }),
    }),
  ];
}
