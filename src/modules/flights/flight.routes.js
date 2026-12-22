import { z } from 'zod';
import { defineRoute } from '../../docs/route.js';
import { AppError } from '../../common/errors/app-error.js';
import { passengerType } from '../../integrations/suppliers/tripjack.js';
import {
  contact,
  flightAmount,
  flightSeat,
  isoDate,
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
const count = (max, min = 0) => z.coerce.number().int().min(min).max(max).default(min);

/** The fare id is for the server only. */
const forClient = ({ priceId: _priceId, ...flight }) => flight;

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
      description:
        'One way. For a round trip search each direction. Send the passenger counts (`adults` 12+ years, `children` 2 to 11, `infants` under 2); the booking must have the same passengers. `farePaise` is for one adult and `totalPaise` for everyone searched. Each result has a `quoteId` valid for 15 minutes.',
      request: {
        query: z
          .strictObject({
            from: code,
            to: code,
            date: travelDate,
            adults: count(9, 1),
            children: count(8),
            infants: count(4),
          })
          .refine((v) => v.infants <= v.adults, { path: ['infants'], message: 'cannot be more than adults' })
          .refine((v) => v.adults + v.children <= 9, { path: ['children'], message: 'at most 9 travellers with a seat' })
          .refine((v) => v.from !== v.to, { path: ['to'], message: 'must differ from "from"' }),
      },
      success: { data: z.array(flight) },
      errors: ERRORS,
      handler: async ({ query }) => ({
        data: (
          await Promise.all((await supplier().flights(query)).map((f) => orders.quote('FLIGHT', f)))
        ).map(forClient),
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
        data: forClient({ quoteId: params.quoteId, ...(await orders.readQuote('FLIGHT', params.quoteId)) }),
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
      description: `Creates an order awaiting payment. The price comes from the quote and the chosen seats. For real flights the price is checked with the airline now, \`dob\` is required for every traveller, seats cannot be chosen yet, and the travellers must match the search (adults, children, infants by age). The ticket is issued once the payment succeeds. Each traveller may have a \`seat\` from the seat map; seats are held for 15 minutes. ${OFFER_NOTE}`,
      auth: { audience: 'b2c' },
      request: {
        body: z.strictObject({
          quoteId,
          travellers: z
            .array(z.strictObject({ ...traveller, dob: isoDate.optional(), seat: flightSeat.optional() }))
            .min(1)
            .max(9),
          contact,
          offerCode: offerCode.optional(),
        }),
      },
      example: {
        quoteId: 'from-search',
        travellers: [{ name: 'Ravi Kumar', age: 30, gender: 'MALE', dob: '1996-05-14', seat: '2A' }],
        contact: { mobile: '9876543210', email: 'ravi@example.com' },
      },
      success: { status: 201, message: 'Booking created', data: orderView },
      errors: ['QUOTE_EXPIRED', 'SEAT_UNAVAILABLE', 'OFFER_NOT_APPLICABLE', ...ERRORS],
      handler: async ({ body, req }) => {
        const quoted = await orders.readQuote('FLIGHT', body.quoteId);
        const seats = body.travellers.map((t) => t.seat).filter(Boolean);
        const invalid = (field, message) =>
          new AppError('VALIDATION_ERROR', { details: [{ field: `body.${field}`, message }] });
        let amountPaise;
        let item = quoted;
        if (quoted.priceId) {
          // A real flight: the travellers must be those searched, and the airline confirms the price now.
          const wanted = quoted.pax;
          const given = { ADULT: 0, CHILD: 0, INFANT: 0 };
          for (const t of body.travellers) given[passengerType(t.age)] += 1;
          if (Object.keys(given).some((type) => given[type] !== wanted[type])) {
            throw invalid('travellers', `must be ${wanted.ADULT} adult(s), ${wanted.CHILD} child(ren), ${wanted.INFANT} infant(s) by age, as searched`);
          }
          if (body.travellers.some((t) => !t.dob)) throw invalid('travellers', 'dob is required for every traveller');
          if (body.travellers.some((t) => t.name.trim().split(/\s+/).length < 2)) {
            throw invalid('travellers', 'give first and last name for every traveller');
          }
          if (seats.length) throw invalid('travellers', 'choosing a seat is not available for this flight yet');
          const fresh = await supplier().reviewFlight(quoted);
          amountPaise = fresh.totalPaise;
          item = { ...quoted, totalPaise: fresh.totalPaise };
        } else {
          amountPaise = flightAmount(supplier(), quoted.farePaise, body.travellers.length, seats);
        }
        // Priced before the quote is used up.
        const offer = body.offerCode ? await orders.priceOffer('FLIGHT', amountPaise, body.offerCode) : undefined;
        const taken = await orders.takeQuote('FLIGHT', body.quoteId);
        item = { ...taken, ...item };
        let order;
        try {
          order = await orders.create(req.auth.account._id, {
            type: 'FLIGHT',
            amountPaise,
            offer,
            travelAt: new Date(item.departureAt),
            details: { ...item, travellers: body.travellers, contact: body.contact },
            seats,
            isMock: supplier().flightsMock,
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
