import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import {
  adminLogin,
  bearer,
  buildTestApp,
  connectTestDependencies,
  createAdmin,
  customerLogin,
  disconnectTestDependencies,
} from './helpers/test-app.js';

let ctx;
let me;
let other;
let admin;

const date = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
const contact = { mobile: '9876543210', email: 'ravi@example.com' };
const person = { name: 'Ravi Kumar', age: 30, gender: 'MALE' };
const get = (path, who = me) => ctx.api().get(`/api/v1${path}`).set(bearer(who));
const post = (path, body = {}, who = me) => ctx.api().post(`/api/v1${path}`).set(bearer(who)).send(body);

beforeAll(async () => {
  await connectTestDependencies();
  ctx = buildTestApp({ env: { SUPPLIER_PROVIDER: 'mock' } });
  await createAdmin();
  admin = await adminLogin(ctx).expect(200);
  me = await customerLogin(ctx);
  other = await customerLogin(ctx, '9876500000');
});
afterAll(disconnectTestDependencies);

describe('flights, orders and cancellation', () => {
  it('books at the server price, confirms in test mode and cancels once', async () => {
    const found = await get(`/b2c/flights/search?from=DEL&to=BOM&date=${date}`).expect(200);
    const { quoteId, farePaise } = found.body.data[0];
    const body = { quoteId, travellers: [person, person], contact };
    const booked = await post('/b2c/flights/bookings', body).expect(201);
    expect(booked.body.data).toMatchObject({ status: 'PENDING_PAYMENT', amountPaise: farePaise * 2, isMock: true });
    await post('/b2c/flights/bookings', body).expect(410);

    const { id } = booked.body.data;
    await get(`/b2c/orders/${id}`, other).expect(404);
    await post(`/b2c/orders/${id}/test-confirm`, {}, other).expect(404);

    await post('/admin/offers', {
      code: 'FLY500', title: 'Flat off', service: 'FLIGHT', discountType: 'FLAT', value: 50000,
    }, admin).expect(201);
    const discounted = await post(`/b2c/orders/${id}/apply-offer`, { code: 'fly500' }).expect(200);
    expect(discounted.body.data.payablePaise).toBe(farePaise * 2 - 50000);

    await post(`/b2c/orders/${id}/test-confirm`).expect(200);
    const upcoming = await get('/b2c/orders?view=upcoming').expect(200);
    expect(upcoming.body.data).toHaveLength(1);
    const cancelled = await post(`/b2c/orders/${id}/cancel`).expect(200);
    expect(cancelled.body.data.refund.status).toBe('PENDING');
    await post(`/b2c/orders/${id}/cancel`).expect(409);
    const queue = await get('/admin/orders?refundStatus=PENDING', admin).expect(200);
    expect(queue.body.data).toHaveLength(1);
  });
});

describe('flight seats', () => {
  it('prices, holds and releases the chosen seats', async () => {
    const search = async () => (await get(`/b2c/flights/search?from=DEL&to=BOM&date=${date}`).expect(200)).body.data[0];
    const first = await search();
    const map = async (id) => (await get(`/b2c/flights/seats/${id}`).expect(200)).body.data;
    const seat = (seats, number) => seats.find((s) => s.number === number);
    const before = await map(first.quoteId);
    expect(seat(before, '1A')).toEqual({ number: '1A', farePaise: first.farePaise + 50000, available: true });
    expect(seat(before, '2A').farePaise).toBe(first.farePaise);

    const person = { name: 'Ravi Kumar', age: 30, gender: 'MALE' };
    const book = (quoteId, ...seats) =>
      post('/b2c/flights/bookings', {
        quoteId,
        travellers: seats.map((s) => ({ ...person, ...(s && { seat: s }) })),
        contact: { mobile: '9876543210', email: 'ravi@example.com' },
      });
    await book(first.quoteId, '2A', '2A').expect(400);
    await book(first.quoteId, '40F').expect(400);
    const booked = await book(first.quoteId, '1a', undefined).expect(201);
    expect(booked.body.data.amountPaise).toBe(first.farePaise * 2 + 50000);

    const second = await search();
    expect(seat(await map(second.quoteId), '1A').available).toBe(false);
    const clash = await book(second.quoteId, '1A').expect(409);
    expect(clash.body.error.code).toBe('SEAT_UNAVAILABLE');
    await book(second.quoteId, '2B').expect(201);

    const id = booked.body.data.id;
    await post(`/b2c/orders/${id}/test-confirm`, {}).expect(200);
    await post(`/b2c/orders/${id}/cancel`, {}).expect(200);
    expect(seat(await map((await search()).quoteId), '1A').available).toBe(true);
  });
});

describe('bus seats', () => {
  it('does not let two customers hold one seat', async () => {
    const search = async (who) => (await get(`/b2c/buses/search?from=Delhi&to=Jaipur&date=${date}`, who)).body.data[0];
    const book = (trip, who) =>
      post('/b2c/buses/bookings', {
        quoteId: trip.quoteId,
        boardingPoint: trip.boardingPoints[0],
        droppingPoint: trip.droppingPoints[0],
        passengers: [{ ...person, seat: 'L7' }],
        contact,
      }, who);
    await book(await search(me), me).expect(201);
    const second = await search(other);
    await book(second, other).expect(409);
    const seats = await get(`/b2c/buses/seats/${second.quoteId}`, other);
    expect(seats.status).toBe(200);
    expect(seats.body.data.find((s) => s.number === 'L7').available).toBe(false);
  });
});

describe('recharge, bills, passengers and support', () => {
  it('creates orders and keeps records private', async () => {
    await post('/b2c/recharge/orders', { mobile: '9876543210', operatorId: 'airtel', planId: 'p299' }).expect(201);
    const bill = await post('/b2c/bills/fetch', { billerId: 'mock-electricity', consumerNumber: '102345678' }).expect(200);
    await post('/b2c/bills/orders', { upiId: 'payer@okaxis', quoteId: bill.body.data.quoteId }).expect(201);

    const saved = await post('/b2c/passengers', person).expect(201);
    await ctx.api().delete(`/api/v1/b2c/passengers/${saved.body.data.id}`).set(bearer(other)).expect(404);

    const ticket = await post('/b2c/support/tickets', { subject: 'Help', message: 'Please help' }).expect(201);
    await get(`/b2c/support/tickets/${ticket.body.data.id}`, other).expect(404);
    await post(`/admin/support/tickets/${ticket.body.data.id}/reply`, { message: 'Done' }, admin).expect(200);
    await get('/admin/orders').expect(401);
  });

  it('answers 503 when no supplier is configured', async () => {
    const bare = buildTestApp();
    await bare.api().get('/api/v1/b2c/recharge/operators').expect(503);
  });
});
