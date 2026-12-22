import { z } from 'zod';
import { AppError } from '../../common/errors/app-error.js';

export const orderView = z.object({
  id: z.string(),
  reference: z.string(),
  type: z.string(),
  status: z.string(),
  amountPaise: z.number().int(),
  discountPaise: z.number().int(),
  payablePaise: z.number().int(),
  totalPaise: z.number().int(),
  offerCode: z.string().nullable(),
  details: z.record(z.string(), z.unknown()),
  travelAt: z.string().nullable(),
  providerReference: z.string().nullable(),
  isMock: z.boolean(),
  expiresAt: z.string(),
  refund: z.object({ amountPaise: z.number().int(), feePaise: z.number().int(), status: z.string() }).nullable(),
  createdAt: z.string(),
});

/** Keeps what the bill network needs, but the client does not, out of responses. */
const publicDetails = ({ raw: _raw, device: _device, priceId: _priceId, ...details }) => details;

export const toOrder = (o) => ({
  id: String(o._id),
  reference: o.reference,
  type: o.type,
  status: o.status,
  amountPaise: o.amountPaise,
  discountPaise: o.discountPaise,
  payablePaise: o.amountPaise - o.discountPaise,
  // Same value. The B2C site shows `totalPaise`, and otherwise falls back to the undiscounted amount.
  totalPaise: o.amountPaise - o.discountPaise,
  offerCode: o.offerCode ?? null,
  details: publicDetails(o.details),
  travelAt: o.travelAt?.toISOString() ?? null,
  providerReference: o.providerReference ?? null,
  isMock: o.isMock,
  expiresAt: o.expiresAt.toISOString(),
  refund: o.refund ? { amountPaise: o.refund.amountPaise, feePaise: o.refund.feePaise, status: o.refund.status } : null,
  createdAt: o.createdAt.toISOString(),
});

export const isoDate = z.iso.date();
export const travelDate = z.iso
  .date()
  .refine((d) => d >= new Date().toISOString().slice(0, 10), 'must not be in the past');
export const quoteId = z.string().min(8).max(40);
export const traveller = {
  name: z.string().trim().min(2).max(80),
  age: z.number().int().min(0).max(120),
  gender: z.enum(['MALE', 'FEMALE', 'OTHER']),
};
export const offerCode = z.string().trim().toUpperCase().min(3).max(20);
export const OFFER_NOTE =
  'Send `offerCode` to book with a coupon. An unusable code rejects the booking and keeps the quote, so the user can correct it.';
export const flightSeat = z.string().trim().toUpperCase().regex(/^\d{1,2}[A-F]$/, 'must look like 12A');

/** Price of a flight booking: the chosen seat's fare, or the quoted fare for a traveller without one. */
export function flightAmount(supplier, farePaise, travellerCount, seats) {
  const fares = new Map(supplier.flightSeats(farePaise).map((s) => [s.number, s.farePaise]));
  const invalid = (message) => new AppError('VALIDATION_ERROR', { details: [{ field: 'body.seat', message }] });
  if (new Set(seats).size !== seats.length) throw invalid('seats must be different');
  if (seats.length > travellerCount) throw invalid('more seats than travellers');
  if (seats.some((seat) => !fares.has(seat))) throw invalid('unknown seat number');
  const chosen = seats.reduce((sum, seat) => sum + fares.get(seat), 0);
  return chosen + (travellerCount - seats.length) * farePaise;
}
export const contact = z.strictObject({
  mobile: z.string().regex(/^[6-9]\d{9}$/, 'must be a 10 digit Indian mobile number'),
  email: z.email().max(254),
});
