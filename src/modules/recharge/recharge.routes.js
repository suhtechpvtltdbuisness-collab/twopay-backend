import { z } from 'zod';
import { AppError } from '../../common/errors/app-error.js';
import { defineRoute } from '../../docs/route.js';
import { OFFER_NOTE, offerCode, orderView, toOrder } from '../orders/order.schema.js';

const TAG = 'B2C Recharge';
const operatorId = z.string().trim().min(2).max(30);

export function rechargeRoutes({ orders, supplier }) {
  const findOperator = (id) => {
    const found = supplier().operators().find((o) => o.id === id);
    if (!found) throw new AppError('NOT_FOUND', { message: 'Operator not found' });
    return found;
  };

  return [
    defineRoute({
      method: 'get',
      path: '/b2c/recharge/operators',
      tag: TAG,
      summary: 'Mobile operators',
      success: { data: z.array(z.object({ id: z.string(), name: z.string() })) },
      errors: ['SERVICE_UNAVAILABLE'],
      handler: async () => ({ data: supplier().operators() }),
    }),

    defineRoute({
      method: 'get',
      path: '/b2c/recharge/plans',
      tag: TAG,
      summary: 'Recharge plans',
      request: { query: z.strictObject({ operatorId }) },
      success: {
        data: z.array(
          z.object({ id: z.string(), amountPaise: z.number(), validity: z.string(), description: z.string() }),
        ),
      },
      errors: ['NOT_FOUND', 'SERVICE_UNAVAILABLE'],
      handler: async ({ query }) => {
        findOperator(query.operatorId);
        return { data: supplier().plans() };
      },
    }),

    defineRoute({
      method: 'post',
      path: '/b2c/recharge/orders',
      tag: TAG,
      summary: 'Create a recharge',
      description: `Creates an order awaiting payment. Check its status with \`GET /b2c/orders/:id\`. ${OFFER_NOTE}`,
      auth: { audience: 'b2c' },
      request: {
        body: z.strictObject({
          mobile: z.string().regex(/^[6-9]\d{9}$/, 'must be a 10 digit Indian mobile number'),
          operatorId,
          planId: z.string().max(30),
          offerCode: offerCode.optional(),
        }),
      },
      example: { mobile: '9876543210', operatorId: 'airtel', planId: 'p299' },
      success: { status: 201, message: 'Recharge created', data: orderView },
      errors: ['NOT_FOUND', 'OFFER_NOT_APPLICABLE', 'SERVICE_UNAVAILABLE'],
      handler: async ({ body, req }) => {
        const operator = findOperator(body.operatorId);
        const plan = supplier().plans().find((p) => p.id === body.planId);
        if (!plan) throw new AppError('NOT_FOUND', { message: 'Plan not found' });
        const offer = body.offerCode
          ? await orders.priceOffer('RECHARGE', plan.amountPaise, body.offerCode)
          : undefined;
        const order = await orders.create(req.auth.account._id, {
          type: 'RECHARGE',
          amountPaise: plan.amountPaise,
          offer,
          details: { mobile: body.mobile, operator: operator.name, plan },
        });
        return { data: toOrder(order) };
      },
    }),
  ];
}
