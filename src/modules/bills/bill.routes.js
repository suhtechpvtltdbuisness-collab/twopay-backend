import { z } from 'zod';
import { AppError } from '../../common/errors/app-error.js';
import { defineRoute } from '../../docs/route.js';
import { OFFER_NOTE, offerCode, orderView, quoteId, toOrder } from '../orders/order.schema.js';

const TAG = 'B2C Bills';
const biller = z.object({ id: z.string(), category: z.string(), name: z.string(), idLabel: z.string() });

export function billRoutes({ orders, supplier }) {
  return [
    defineRoute({
      method: 'get',
      path: '/b2c/bills/categories',
      tag: TAG,
      summary: 'Bill categories',
      success: { data: z.array(z.string()) },
      errors: ['SERVICE_UNAVAILABLE'],
      handler: async () => ({ data: [...new Set(supplier().billers().map((b) => b.category))] }),
    }),

    defineRoute({
      method: 'get',
      path: '/b2c/bills/billers',
      tag: TAG,
      summary: 'Billers in a category',
      request: { query: z.strictObject({ category: z.string().max(30) }) },
      success: { data: z.array(biller) },
      errors: ['SERVICE_UNAVAILABLE'],
      handler: async ({ query }) => ({
        data: supplier()
          .billers()
          .filter((b) => b.category === query.category),
      }),
    }),

    defineRoute({
      method: 'post',
      path: '/b2c/bills/fetch',
      tag: TAG,
      summary: 'Fetch a bill',
      auth: { audience: 'b2c' },
      request: {
        body: z.strictObject({ billerId: z.string().max(40), consumerNumber: z.string().trim().min(3).max(30) }),
      },
      example: { billerId: 'mock-electricity', consumerNumber: '102345678' },
      success: { data: z.looseObject({ quoteId: z.string(), amountPaise: z.number() }) },
      errors: ['NOT_FOUND', 'SERVICE_UNAVAILABLE'],
      handler: async ({ body }) => {
        const found = supplier().billers().find((b) => b.id === body.billerId);
        if (!found) throw new AppError('NOT_FOUND', { message: 'Biller not found' });
        const bill = supplier().bill(body);
        return {
          data: await orders.quote('BILL', {
            ...bill,
            biller: found.name,
            category: found.category,
            consumerNumber: body.consumerNumber,
          }),
        };
      },
    }),

    defineRoute({
      method: 'post',
      path: '/b2c/bills/orders',
      tag: TAG,
      summary: 'Pay a fetched bill',
      description: `Creates an order awaiting payment. The receipt is \`GET /b2c/orders/:id\`. ${OFFER_NOTE}`,
      auth: { audience: 'b2c' },
      request: { body: z.strictObject({ quoteId, offerCode: offerCode.optional() }) },
      example: { quoteId: 'from-fetch' },
      success: { status: 201, message: 'Bill order created', data: orderView },
      errors: ['QUOTE_EXPIRED', 'OFFER_NOT_APPLICABLE', 'SERVICE_UNAVAILABLE'],
      handler: async ({ body, req }) => {
        const quoted = await orders.readQuote('BILL', body.quoteId);
        const offer = body.offerCode
          ? await orders.priceOffer('BILL', quoted.amountPaise, body.offerCode)
          : undefined;
        const bill = await orders.takeQuote('BILL', body.quoteId);
        const order = await orders.create(req.auth.account._id, {
          type: 'BILL',
          amountPaise: bill.amountPaise,
          offer,
          details: bill,
        });
        return { data: toOrder(order) };
      },
    }),
  ];
}
