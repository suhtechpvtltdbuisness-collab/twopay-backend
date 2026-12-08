import { z } from 'zod';
import { AppError } from '../../common/errors/app-error.js';
import { listQuerySchema, objectId } from '../../common/validators/list-query.js';
import { defineRoute } from '../../docs/route.js';
import { ORDER_STATUSES, ORDER_TYPES } from './order.model.js';
import { orderView, toOrder, traveller } from './order.schema.js';
import { Passenger } from './passenger.model.js';

const TAG = 'B2C My Account';
const auth = { audience: 'b2c' };
const params = z.strictObject({ id: objectId });
const passengerView = z.object({ id: z.string(), name: z.string(), age: z.number(), gender: z.string() });
const toPassenger = (p) => ({ id: String(p._id), name: p.name, age: p.age, gender: p.gender });
const refundQuote = z.object({ feePaise: z.number().int(), amountPaise: z.number().int() });

const page = async (result) => {
  const { items, meta } = await result;
  return { data: items.map(toOrder), meta };
};

export function orderRoutes(container) {
  const { env, orders, bills } = container;

  async function testConfirm(customerId, id) {
    if (env.NODE_ENV === 'production' && !env.DEMO_MODE) throw new AppError('FORBIDDEN');
    const order = await orders.getOwn(customerId, id);
    return order.type === 'BILL' ? bills.testPay(order) : orders.testConfirm(customerId, id);
  }
  const me = (req) => req.auth.account._id;
  const route = (method, path, summary, extra) =>
    defineRoute({ method, path, tag: TAG, summary, auth, ...extra });

  return [
    route('get', '/b2c/orders', 'My bookings, recharges and bill payments', {
      description: '`view` is for journeys: upcoming, completed or cancelled. Use `type=RECHARGE` for recharge history.',
      request: {
        query: listQuerySchema(['createdAt', 'travelAt'], {
          type: z.enum(ORDER_TYPES).optional(),
          view: z.enum(['upcoming', 'completed', 'cancelled']).optional(),
        }),
      },
      success: { data: z.array(orderView) },
      handler: ({ query, req }) => page(orders.listOwn(me(req), query)),
    }),

    route('get', '/b2c/orders/:id', 'Order details, ticket or receipt', {
      description: 'A CONFIRMED order carries the PNR or receipt number in `providerReference`. Also shows refund status.',
      request: { params },
      success: { data: orderView },
      errors: ['NOT_FOUND'],
      handler: async ({ params: { id }, req }) => ({ data: toOrder(await orders.getOwn(me(req), id)) }),
    }),

    route('get', '/b2c/orders/:id/offers', 'Coupons for this order', {
      description:
        'Only coupons of the same service that are active and not expired. `discountPaise` is the saving on this order. Show those with `applicable: false` as locked, then apply one with `apply-offer`.',
      request: { params },
      success: {
        data: z.array(
          z.object({
            code: z.string(),
            title: z.string(),
            discountPaise: z.number().int(),
            applicable: z.boolean(),
            minAmountPaise: z.number().int(),
            validTill: z.string().nullable(),
          }),
        ),
      },
      errors: ['NOT_FOUND', 'INVALID_STATUS_TRANSITION'],
      handler: async ({ params: { id }, req }) => ({ data: await orders.offersFor(me(req), id) }),
    }),

    route('post', '/b2c/orders/:id/apply-offer', 'Apply a coupon', {
      request: { params, body: z.strictObject({ code: z.string().trim().toUpperCase().min(3).max(20) }) },
      example: { code: 'FLY500' },
      success: { message: 'Offer applied', data: orderView },
      errors: ['NOT_FOUND', 'OFFER_NOT_APPLICABLE', 'INVALID_STATUS_TRANSITION'],
      handler: async ({ params: { id }, body, req }) => ({
        data: toOrder(await orders.applyOffer(me(req), id, body.code)),
      }),
    }),

    route('delete', '/b2c/orders/:id/offer', 'Remove the coupon', {
      request: { params },
      success: { message: 'Offer removed', data: orderView },
      errors: ['NOT_FOUND', 'INVALID_STATUS_TRANSITION'],
      handler: async ({ params: { id }, req }) => ({ data: toOrder(await orders.removeOffer(me(req), id)) }),
    }),

    route('post', '/b2c/orders/:id/test-confirm', 'TEST ONLY: confirm without payment', {
      description:
        'Stands in for the payment gateway, which is not integrated yet. Works only with test suppliers outside production. A bill order may answer PROCESSING or FAILED. Do not build the final UI on it.',
      request: { params },
      success: { message: 'Order confirmed (test)', data: orderView },
      errors: ['NOT_FOUND', 'FORBIDDEN', 'INVALID_STATUS_TRANSITION', 'SERVICE_UNAVAILABLE'],
      handler: async ({ params: { id }, req }) => ({ data: toOrder(await testConfirm(me(req), id)) }),
    }),

    route('get', '/b2c/orders/:id/cancellation', 'Cancellation charge', {
      request: { params },
      success: { data: refundQuote },
      errors: ['NOT_FOUND', 'INVALID_STATUS_TRANSITION'],
      handler: async ({ params: { id }, req }) => ({ data: await orders.cancellationQuote(me(req), id) }),
    }),

    route('post', '/b2c/orders/:id/cancel', 'Cancel a booking', {
      description: 'The refund stays PENDING: money is not moved until a payment gateway is integrated.',
      request: { params },
      success: { message: 'Booking cancelled', data: orderView },
      errors: ['NOT_FOUND', 'INVALID_STATUS_TRANSITION'],
      handler: async ({ params: { id }, req }) => ({ data: toOrder(await orders.cancel(me(req), id)) }),
    }),

    route('get', '/b2c/passengers', 'Saved passengers', {
      success: { data: z.array(passengerView) },
      handler: async ({ req }) => ({
        data: (await Passenger.find({ customer: me(req) }).sort({ createdAt: -1 }).limit(50)).map(toPassenger),
      }),
    }),

    route('post', '/b2c/passengers', 'Save a passenger', {
      request: { body: z.strictObject(traveller) },
      example: { name: 'Ravi Kumar', age: 30, gender: 'MALE' },
      success: { status: 201, message: 'Passenger saved', data: passengerView },
      handler: async ({ body, req }) => ({
        data: toPassenger(await Passenger.create({ ...body, customer: me(req) })),
      }),
    }),

    route('delete', '/b2c/passengers/:id', 'Delete a saved passenger', {
      request: { params },
      success: { message: 'Passenger deleted', data: z.null() },
      errors: ['NOT_FOUND'],
      handler: async ({ params: { id }, req }) => {
        const { deletedCount } = await Passenger.deleteOne({ _id: id, customer: me(req) });
        if (!deletedCount) throw new AppError('NOT_FOUND', { message: 'Passenger not found' });
        return { data: null };
      },
    }),

    defineRoute({
      method: 'get',
      path: '/admin/orders',
      tag: 'Admin Orders',
      summary: 'List orders and refunds',
      description: 'Use `refundStatus=PENDING` for the refund queue.',
      auth: { audience: 'admin', permission: 'orders:read' },
      request: {
        query: listQuerySchema(['createdAt'], {
          type: z.enum(ORDER_TYPES).optional(),
          status: z.enum(ORDER_STATUSES).optional(),
          refundStatus: z.enum(['PENDING', 'PROCESSED']).optional(),
        }),
      },
      success: { data: z.array(orderView) },
      handler: ({ query }) => page(orders.list(query)),
    }),

    defineRoute({
      method: 'get',
      path: '/admin/orders/:id',
      tag: 'Admin Orders',
      summary: 'Get an order',
      auth: { audience: 'admin', permission: 'orders:read' },
      request: { params },
      success: { data: orderView },
      errors: ['NOT_FOUND'],
      handler: async ({ params: { id } }) => ({ data: toOrder(await orders.get(id)) }),
    }),
  ];
}
