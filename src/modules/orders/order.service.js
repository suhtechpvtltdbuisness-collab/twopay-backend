import mongoose from 'mongoose';
import { AppError } from '../../common/errors/app-error.js';
import { randomDigits, randomToken } from '../../common/utils/crypto.js';
import { paginate } from '../../common/utils/paginate.js';
import { Offer } from '../offers/offer.model.js';
import { Order, offerServiceFor, RECHARGE_CATEGORY } from './order.model.js';

const QUOTE_TTL = 900;
const HOLD_TTL = 900;
// Mock cancellation charge. Real charges come from the supplier's fare rules.
const CANCEL_FEE_PERCENT = 10;

const notFound = () => new AppError('NOT_FOUND', { message: 'Order not found' });
const wrongStatus = (message) => new AppError('INVALID_STATUS_TRANSITION', { message });
const seatKey = (tripId, seat) => `seat:${tripId}:${seat}`;

export function createOrderService({ env, store, supplier }) {
  const quoteKey = (type, id) => `quote:${type}:${id}`;

  async function getOwn(customerId, id) {
    const order = await Order.findOne({ _id: id, customer: customerId });
    if (!order) throw notFound();
    return order;
  }

  /** The price of an order may change only while it can still be paid. */
  const payable = (customerId, id) => ({
    _id: id,
    customer: customerId,
    status: 'PENDING_PAYMENT',
    expiresAt: mongoose.trusted({ $gt: new Date() }),
  });
  const canReprice = (order) => order.status === 'PENDING_PAYMENT' && order.expiresAt > new Date();
  const notRepriceable = () => wrongStatus('Offers can be changed only on an unpaid order that has not expired');

  const discountFor = (offer, amountPaise) => {
    const raw = offer.discountType === 'FLAT' ? offer.value : Math.floor((amountPaise * offer.value) / 100);
    return Math.min(raw, offer.maxDiscountPaise ?? raw, amountPaise);
  };

  /** The one place a coupon is checked and priced, before or after the order exists. */
  async function priceOffer(type, amountPaise, code) {
    const offer = await Offer.findOne({ code, active: true });
    const usable =
      offer &&
      offer.service === type &&
      amountPaise >= offer.minAmountPaise &&
      (!offer.validTill || offer.validTill > new Date());
    if (!usable) throw new AppError('OFFER_NOT_APPLICABLE');
    return { offerCode: offer.code, discountPaise: discountFor(offer, amountPaise) };
  }

  const seatsOf = (order) => {
    const people = { BUS: order.details.passengers, FLIGHT: order.details.travellers }[order.type] ?? [];
    return people.map((p) => p.seat).filter(Boolean);
  };

  async function releaseSeats(order) {
    for (const seat of seatsOf(order)) {
      const key = seatKey(order.details.tripId, seat);
      if ((await store.get(key)) === String(order._id)) await store.del(key);
    }
  }

  function refundFor(order) {
    if (!['FLIGHT', 'BUS'].includes(order.type)) throw wrongStatus('Recharges and bill payments cannot be cancelled');
    if (order.type === 'FLIGHT' && !order.isMock) throw wrongStatus('This flight is ticketed with the airline. Contact support to cancel it');
    if (order.status !== 'CONFIRMED') throw wrongStatus('Only a confirmed booking can be cancelled');
    if (order.travelAt <= new Date()) throw wrongStatus('The journey has already started');
    const paid = order.amountPaise - order.discountPaise;
    const feePaise = Math.round((paid * CANCEL_FEE_PERCENT) / 100);
    return { feePaise, amountPaise: paid - feePaise };
  }

  /** Marks a paid flight, bus or recharge order as confirmed and keeps its seats. */
  async function confirm(customerId, id, providerReference, details = {}) {
    const order = await Order.findOneAndUpdate(
      { _id: id, customer: customerId, status: 'PENDING_PAYMENT', expiresAt: mongoose.trusted({ $gt: new Date() }) },
      { status: 'CONFIRMED', providerReference, ...details },
      { returnDocument: 'after' },
    );
    if (!order) {
      await getOwn(customerId, id);
      throw wrongStatus('The order is not awaiting payment or has expired');
    }
    const seconds = order.travelAt ? Math.ceil((order.travelAt - Date.now()) / 1000) : 0;
    for (const seat of seatsOf(order)) {
      await store.set(seatKey(order.details.tripId, seat), String(order._id), Math.max(seconds, HOLD_TTL));
    }
    return order;
  }

  return {
    getOwn,
    priceOffer,

    /** After a verified payment. Refuses if the seat hold lapsed and someone else took a seat. */
    async confirmPaid(customerId, id, paymentReference) {
      const order = await getOwn(customerId, id);
      for (const seat of seatsOf(order)) {
        const holder = await store.get(seatKey(order.details.tripId, seat));
        if (holder && holder !== String(order._id)) throw new AppError('SEAT_UNAVAILABLE', { message: `Seat ${seat} is no longer available` });
      }
      if (order.type === 'FLIGHT' && !order.isMock) {
        // The money is in. Ticket the flight now; a refusal sends the payment back to the customer.
        const ticket = await supplier().bookFlight(order);
        return confirm(customerId, id, ticket.providerReference, {
          $set: { 'details.pnr': ticket.pnr, 'details.paymentReference': paymentReference },
        });
      }
      // Buses, recharges and bills have no real supplier yet, so the ticket number is the payment reference.
      return confirm(customerId, id, `PG${paymentReference}`);
    },

    /** Remembers a priced item on the server. Clients send back only its id, never a price. */
    async quote(type, item) {
      const quoteId = randomToken(12);
      await store.set(quoteKey(type, quoteId), item, QUOTE_TTL);
      return { quoteId, ...item };
    },

    async readQuote(type, quoteId) {
      const item = await store.get(quoteKey(type, quoteId));
      if (!item) throw new AppError('QUOTE_EXPIRED');
      return item;
    },

    /** Single use, so a repeated submit cannot create a second order. */
    async takeQuote(type, quoteId) {
      const item = await store.take(quoteKey(type, quoteId));
      if (!item) throw new AppError('QUOTE_EXPIRED');
      return item;
    },

    /** Gives a quote back when the order could not be created, so the user can pick another seat. */
    restoreQuote: (type, quoteId, item) => store.set(quoteKey(type, quoteId), item, QUOTE_TTL),

    async create(customerId, { type, amountPaise, details, travelAt, seats = [], offer = {}, isMock }) {
      const _id = new mongoose.Types.ObjectId();
      const held = [];
      try {
        for (const seat of seats) {
          const key = seatKey(details.tripId, seat);
          if (!(await store.setIfAbsent(key, String(_id), HOLD_TTL))) {
            throw new AppError('SEAT_UNAVAILABLE', { message: `Seat ${seat} is no longer available` });
          }
          held.push(key);
        }
        return await Order.create({
          _id,
          reference: `T2P-${Date.now().toString(36).toUpperCase()}-${randomDigits(4)}`,
          customer: customerId,
          type,
          amountPaise,
          ...offer,
          details,
          travelAt,
          isMock: isMock ?? supplier().isMock,
          expiresAt: new Date(Date.now() + HOLD_TTL * 1000),
        });
      } catch (error) {
        for (const key of held) await store.del(key);
        throw error;
      }
    },

    async seatsTaken(tripId, seats) {
      const states = await Promise.all(seats.map((seat) => store.get(seatKey(tripId, seat))));
      return new Set(seats.filter((_, i) => states[i]));
    },

    /** DEVELOPMENT AND DEMO ONLY: stands in for a successful payment until a gateway is integrated. */
    async testConfirm(customerId, id) {
      const order = await getOwn(customerId, id);
      if ((env.NODE_ENV === 'production' && !env.DEMO_MODE) || !order.isMock) throw new AppError('FORBIDDEN');
      return confirm(customerId, id, `MOCK${randomDigits(8)}`);
    },

    async cancellationQuote(customerId, id) {
      return refundFor(await getOwn(customerId, id));
    },

    async cancel(customerId, id) {
      const refund = refundFor(await getOwn(customerId, id));
      const order = await Order.findOneAndUpdate(
        { _id: id, customer: customerId, status: 'CONFIRMED' },
        { status: 'CANCELLED', cancelledAt: new Date(), refund: { ...refund, status: 'PENDING' } },
        { returnDocument: 'after' },
      );
      if (!order) throw wrongStatus('The booking is already cancelled');
      await releaseSeats(order);
      return order;
    },

    /** Coupons for this order's service, usable ones first, biggest saving on top. */
    async offersFor(customerId, id) {
      const order = await getOwn(customerId, id);
      if (!canReprice(order)) throw notRepriceable();
      const offers = await Offer.find({ service: offerServiceFor(order.type, order.details.category), active: true }).sort({ createdAt: -1 }).limit(100);
      return offers
        .filter((offer) => !offer.validTill || offer.validTill > new Date())
        .map((offer) => {
          const shortByPaise = Math.max(offer.minAmountPaise - order.amountPaise, 0);
          return {
            code: offer.code,
            title: offer.title,
            discountPaise: shortByPaise ? 0 : discountFor(offer, order.amountPaise),
            applicable: !shortByPaise,
            minAmountPaise: offer.minAmountPaise,
            validTill: offer.validTill?.toISOString() ?? null,
          };
        })
        .sort((a, b) => b.applicable - a.applicable || b.discountPaise - a.discountPaise);
    },

    async applyOffer(customerId, id, code) {
      const order = await getOwn(customerId, id);
      if (!canReprice(order)) throw notRepriceable();
      const priced = await priceOffer(offerServiceFor(order.type, order.details.category), order.amountPaise, code);
      const updated = await Order.findOneAndUpdate(
        payable(customerId, id),
        priced,
        { returnDocument: 'after' },
      );
      if (!updated) throw notRepriceable();
      return updated;
    },

    /** Restores the full price. Safe to repeat. */
    async removeOffer(customerId, id) {
      const updated = await Order.findOneAndUpdate(
        payable(customerId, id),
        { $set: { discountPaise: 0 }, $unset: { offerCode: 1 } },
        { returnDocument: 'after' },
      );
      if (updated) return updated;
      await getOwn(customerId, id);
      throw notRepriceable();
    },

    listOwn(customerId, { type, view, ...query }) {
      // $and, because a text search uses $or.
      const ofType = (wanted) => {
        if (wanted !== 'RECHARGE') return wanted ? { type: wanted } : {};
        return { $and: [{ $or: [{ type: 'RECHARGE' }, { type: 'BILL', 'details.category': RECHARGE_CATEGORY }] }] };
      };
      const now = new Date();
      const views = {
        upcoming: { status: 'CONFIRMED', travelAt: mongoose.trusted({ $gt: now }) },
        completed: { status: 'CONFIRMED', travelAt: mongoose.trusted({ $lte: now }) },
        cancelled: { status: 'CANCELLED' },
      };
      return paginate(Order, query, {
        filter: { customer: customerId, ...ofType(type), ...(view ? views[view] : {}) },
        searchFields: ['reference'],
      });
    },

    list({ type, status, refundStatus, ...query }) {
      return paginate(Order, query, {
        filter: {
          ...(type ? { type } : {}),
          ...(status ? { status } : {}),
          ...(refundStatus ? { 'refund.status': refundStatus } : {}),
        },
        searchFields: ['reference'],
      });
    },

    async get(id) {
      const order = await Order.findById(id);
      if (!order) throw notFound();
      return order;
    },
  };
}
