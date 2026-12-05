import { z } from 'zod';
import { defineRoute } from '../../docs/route.js';
import {
  contact,
  flightAmount,
  flightSeat,
  OFFER_NOTE,
  offerCode,
  orderView,
  quoteId,
  toOrder,
  traveller,
  travelDate,
} from '../orders/order.schema.js';

const TAG = 'B2C Flights';
const code = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'must be a 3 letter airport code');
const flight = z.looseObject({ quoteId: z.string(), airline: z.string(), farePaise: z.number() });
const ERRORS = ['SERVICE_UNAVAILABLE'];

export function flightRoutes({ orders, supplier }) {
  return [
    defineRoute({
      method: 'get',
      path: '/b2c/flights/airports',
      tag: TAG,
      summary: 'Search airports',
      request: { query: z.strictObject({ q: z.string().trim().max(40).default('') }) },
      success: { data: z.array(z.object({ code: z.string(), city: z.string() })) },
      errors: ERRORS,
      handler: async ({ query: { q } }) => ({
        data: supplier()
          .airports()
          .filter((a) => `${a.code} ${a.city}`.toLowerCase().includes(q.toLowerCase())),
      }),
    }),

    defineRoute({
      method: 'get',
      path: '/b2c/flights/search',
      tag: TAG,
      summary: 'Search flights',
      description: 'One way. For a round trip search each direction. Each result has a `quoteId` valid for 15 minutes.',
      request: {
        query: z
          .strictObject({ from: code, to: code, date: travelDate })
          .refine((v) => v.from !== v.to, { path: ['to'], message: 'must differ from "from"' }),
      },
      success: { data: z.array(flight) },
      errors: ERRORS,
      handler: async ({ query }) => ({
        data: await Promise.all(supplier().flights(query).map((f) => orders.quote('FLIGHT', f))),
      }),
    }),

    defineRoute({
      method: 'get',
      path: '/b2c/flights/fares/:quoteId',
      tag: TAG,
      summary: 'Fare details',
      request: { params: z.strictObject({ quoteId }) },
      success: { data: flight },
      errors: ['QUOTE_EXPIRED'],
      handler: async ({ params }) => ({
        data: { quoteId: params.quoteId, ...(await orders.readQuote('FLIGHT', params.quoteId)) },
      }),
    }),

    defineRoute({
      method: 'get',
      path: '/b2c/flights/seats/:quoteId',
      tag: TAG,
      summary: 'Flight seat map',
      description: '`farePaise` is the whole price for one traveller in that seat.',
      request: { params: z.strictObject({ quoteId }) },
      success: { data: z.array(z.object({ number: z.string(), farePaise: z.number(), available: z.boolean() })) },
      errors: ['QUOTE_EXPIRED', ...ERRORS],
      handler: async ({ params }) => {
        const trip = await orders.readQuote('FLIGHT', params.quoteId);
        const seats = supplier().flightSeats(trip.farePaise);
        const taken = await orders.seatsTaken(trip.tripId, seats.map((s) => s.number));
        return { data: seats.map((s) => ({ ...s, available: !taken.has(s.number) })) };
      },
    }),

    defineRoute({
      method: 'post',
      path: '/b2c/flights/bookings',
      tag: TAG,
      summary: 'Book a flight',
      description: `Creates an order awaiting payment. The price comes from the quote and the chosen seats. Each traveller may have a \`seat\` from the seat map; seats are held for 15 minutes. ${OFFER_NOTE}`,
      auth: { audience: 'b2c' },
      request: {
        body: z.strictObject({
          quoteId,
          travellers: z
            .array(z.strictObject({ ...traveller, seat: flightSeat.optional() }))
            .min(1)
            .max(9),
          contact,
          offerCode: offerCode.optional(),
        }),
      },
      example: {
        quoteId: 'from-search',
        travellers: [{ name: 'Ravi Kumar', age: 30, gender: 'MALE', seat: '2A' }],
        contact: { mobile: '9876543210', email: 'ravi@example.com' },
      },
      success: { status: 201, message: 'Booking created', data: orderView },
      errors: ['QUOTE_EXPIRED', 'SEAT_UNAVAILABLE', 'OFFER_NOT_APPLICABLE', ...ERRORS],
      handler: async ({ body, req }) => {
        const quoted = await orders.readQuote('FLIGHT', body.quoteId);
        const seats = body.travellers.map((t) => t.seat).filter(Boolean);
        const amountPaise = flightAmount(supplier(), quoted.farePaise, body.travellers.length, seats);
        // Priced before the quote is used up.
        const offer = body.offerCode ? await orders.priceOffer('FLIGHT', amountPaise, body.offerCode) : undefined;
        const item = await orders.takeQuote('FLIGHT', body.quoteId);
        let order;
        try {
          order = await orders.create(req.auth.account._id, {
            type: 'FLIGHT',
            amountPaise,
            offer,
            travelAt: new Date(item.departureAt),
            details: { ...item, travellers: body.travellers, contact: body.contact },
            seats,
          });
        } catch (error) {
          // Keep the quote, so the user can pick another seat.
          await orders.restoreQuote('FLIGHT', body.quoteId, item);
          throw error;
        }
        return { data: toOrder(order) };
      },
    }),
  ];
}
