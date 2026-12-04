import { z } from 'zod';
import { AppError } from '../../common/errors/app-error.js';
import { placeName } from '../../common/validators/fields.js';
import { defineRoute } from '../../docs/route.js';
import { contact, OFFER_NOTE, offerCode, orderView, quoteId, toOrder, traveller, travelDate } from '../orders/order.schema.js';

const TAG = 'B2C Buses';
const bus = z.looseObject({ quoteId: z.string(), tripId: z.string(), operator: z.string(), farePaise: z.number() });
const seat = z.string().regex(/^[A-Z]\d{1,2}$/);

export function busRoutes({ orders, supplier }) {
  return [
    defineRoute({
      method: 'get',
      path: '/b2c/buses/cities',
      tag: TAG,
      summary: 'Search cities',
      request: { query: z.strictObject({ q: z.string().trim().max(40).default('') }) },
      success: { data: z.array(z.string()) },
      errors: ['SERVICE_UNAVAILABLE'],
      handler: async ({ query: { q } }) => ({
        data: supplier()
          .cities()
          .filter((c) => c.toLowerCase().includes(q.toLowerCase())),
      }),
    }),

    defineRoute({
      method: 'get',
      path: '/b2c/buses/search',
      tag: TAG,
      summary: 'Search buses',
      description: 'Results include boarding and dropping points and a `quoteId` valid for 15 minutes.',
      request: { query: z.strictObject({ from: placeName, to: placeName, date: travelDate }) },
      success: { data: z.array(bus) },
      errors: ['SERVICE_UNAVAILABLE'],
      handler: async ({ query }) => ({
        data: await Promise.all(supplier().buses(query).map((b) => orders.quote('BUS', b))),
      }),
    }),

    defineRoute({
      method: 'get',
      path: '/b2c/buses/seats/:quoteId',
      tag: TAG,
      summary: 'Seat map',
      request: { params: z.strictObject({ quoteId }) },
      success: { data: z.array(z.object({ number: z.string(), farePaise: z.number(), available: z.boolean() })) },
      errors: ['QUOTE_EXPIRED', 'SERVICE_UNAVAILABLE'],
      handler: async ({ params }) => {
        const trip = await orders.readQuote('BUS', params.quoteId);
        const seats = supplier().seats();
        const taken = await orders.seatsTaken(trip.tripId, seats.map((s) => s.number));
        return { data: seats.map((s) => ({ ...s, available: !taken.has(s.number) })) };
      },
    }),

    defineRoute({
      method: 'post',
      path: '/b2c/buses/bookings',
      tag: TAG,
      summary: 'Hold seats and book',
      description: `Holds the seats for 15 minutes and creates an order awaiting payment. ${OFFER_NOTE}`,
      auth: { audience: 'b2c' },
      request: {
        body: z.strictObject({
          quoteId,
          boardingPoint: z.string().max(100),
          droppingPoint: z.string().max(100),
          passengers: z
            .array(z.strictObject({ ...traveller, seat }))
            .min(1)
            .max(6)
            .refine((list) => new Set(list.map((p) => p.seat)).size === list.length, 'seats must be different'),
          contact,
          offerCode: offerCode.optional(),
        }),
      },
      example: {
        quoteId: 'from-search',
        boardingPoint: 'Delhi Central ISBT',
        droppingPoint: 'Jaipur Main Bus Stand',
        passengers: [{ name: 'Ravi Kumar', age: 30, gender: 'MALE', seat: 'L7' }],
        contact: { mobile: '9876543210', email: 'ravi@example.com' },
      },
      success: { status: 201, message: 'Seats held', data: orderView },
      errors: ['QUOTE_EXPIRED', 'SEAT_UNAVAILABLE', 'OFFER_NOT_APPLICABLE', 'SERVICE_UNAVAILABLE'],
      handler: async ({ body, req }) => {
        const trip = await orders.readQuote('BUS', body.quoteId);
        const fares = new Map(supplier().seats().map((s) => [s.number, s.farePaise]));
        const invalid = (field, message) =>
          new AppError('VALIDATION_ERROR', { details: [{ field: `body.${field}`, message }] });
        if (!trip.boardingPoints.includes(body.boardingPoint)) throw invalid('boardingPoint', 'is not on this bus');
        if (!trip.droppingPoints.includes(body.droppingPoint)) throw invalid('droppingPoint', 'is not on this bus');
        if (body.passengers.some((p) => !fares.has(p.seat))) throw invalid('passengers', 'unknown seat number');
        const { quoteId: id, offerCode: code, ...booking } = body;
        const amountPaise = body.passengers.reduce((sum, p) => sum + fares.get(p.seat), 0);
        const offer = code ? await orders.priceOffer('BUS', amountPaise, code) : undefined;
        await orders.takeQuote('BUS', id);
        let order;
        try {
          order = await orders.create(req.auth.account._id, {
            type: 'BUS',
            amountPaise,
            offer,
            travelAt: new Date(trip.departureAt),
            details: { ...trip, ...booking },
            seats: body.passengers.map((p) => p.seat),
          });
        } catch (error) {
          await orders.restoreQuote('BUS', id, trip);
          throw error;
        }
        return { data: toOrder(order) };
      },
    }),
  ];
}
