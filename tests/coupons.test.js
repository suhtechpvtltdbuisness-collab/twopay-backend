import { Order } from '../src/modules/orders/order.model.js';
import {
  adminLogin,
  bearer,
  buildTestApp,
  connectTestDependencies,
  createAdmin,
  customerLogin,
  disconnectTestDependencies,
  resetDatabase,
} from './helpers/test-app.js';

beforeAll(connectTestDependencies);
afterAll(disconnectTestDependencies);

let ctx;
let customer;
let admin;
const post = (path, body, auth = customer) => ctx.api().post(`/api/v1${path}`).set(auth).send(body);

beforeEach(async () => {
  await resetDatabase();
  ctx = buildTestApp({ env: { SUPPLIER_PROVIDER: 'mock' } });
  await createAdmin();
  admin = bearer(await adminLogin(ctx).expect(200));
  customer = bearer(await customerLogin(ctx));
});

const offer = (code, extra = {}) =>
  post(
    '/admin/offers',
    { code, title: 'Test offer', service: 'RECHARGE', discountType: 'FLAT', value: 2000, ...extra },
    admin,
  ).expect(201);

// A Rs 299 recharge.
const order = async () =>
  (await post('/b2c/recharge/orders', { mobile: '9876543210', operatorId: 'airtel', planId: 'p299' }).expect(201)).body
    .data;
const apply = (id, code) => post(`/b2c/orders/${id}/apply-offer`, { code });
const remove = (id) => ctx.api().delete(`/api/v1/b2c/orders/${id}/offer`).set(customer);
const read = async (id) => (await ctx.api().get(`/api/v1/b2c/orders/${id}`).set(customer).expect(200)).body.data;

describe('coupons', () => {
  it.each([
    ['flat', { value: 2000 }, 2000],
    ['percentage, rounded down', { discountType: 'PERCENT', value: 15 }, 4485],
    ['capped percentage', { discountType: 'PERCENT', value: 50, maxDiscountPaise: 3000 }, 3000],
    ['flat larger than the order', { value: 100000 }, 29900],
  ])('reduces the total: %s', async (_name, rule, discount) => {
    await offer('SAVE', rule);
    const { id, amountPaise } = await order();
    await apply(id, 'save').expect(200);
    expect(await read(id)).toMatchObject({
      amountPaise,
      discountPaise: discount,
      payablePaise: amountPaise - discount,
      totalPaise: amountPaise - discount,
      offerCode: 'SAVE',
    });
  });

  it('restores the full price on removal, and can be applied again', async () => {
    await offer('SAVE');
    const { id, amountPaise } = await order();
    await apply(id, 'SAVE').expect(200);
    await remove(id).expect(200);
    await remove(id).expect(200);
    expect(await read(id)).toMatchObject({ discountPaise: 0, totalPaise: amountPaise, offerCode: null });
    await apply(id, 'SAVE').expect(200);
  });

  it('leaves the price alone for coupons that do not apply', async () => {
    await offer('OLD', { validTill: '2020-01-01T00:00:00Z' });
    await offer('BUSONLY', { service: 'BUS' });
    await offer('BIGSPEND', { minAmountPaise: 100000 });
    const off = (await offer('OFF')).body.data.id;
    await ctx.api().patch(`/api/v1/admin/offers/${off}`).set(admin).send({ active: false }).expect(200);
    const { id, amountPaise } = await order();
    for (const code of ['NOPE', 'OLD', 'BUSONLY', 'BIGSPEND', 'OFF']) {
      const res = await apply(id, code).expect(409);
      expect(res.body.error.code).toBe('OFFER_NOT_APPLICABLE');
    }
    expect(await read(id)).toMatchObject({ discountPaise: 0, totalPaise: amountPaise });
  });

  it('ignores a price sent by the client', async () => {
    await offer('SAVE');
    const { id } = await order();
    await post(`/b2c/orders/${id}/apply-offer`, { code: 'SAVE', discountPaise: 29900 }).expect(400);
  });

  it('cannot reprice a paid or expired order', async () => {
    await offer('SAVE');
    const paid = (await order()).id;
    await post(`/b2c/orders/${paid}/test-confirm`, {}).expect(200);
    await apply(paid, 'SAVE').expect(409);
    await remove(paid).expect(409);

    const expired = (await order()).id;
    await Order.collection.updateMany({ status: 'PENDING_PAYMENT' }, { $set: { expiresAt: new Date(0) } });
    await apply(expired, 'SAVE').expect(409);
    await remove(expired).expect(409);
  });

  it("cannot touch another customer's order", async () => {
    await offer('SAVE');
    const { id } = await order();
    customer = bearer(await customerLogin(ctx, '9123456780'));
    await apply(id, 'SAVE').expect(404);
    await remove(id).expect(404);
  });

  describe('while booking', () => {
    const recharge = (offerCode) =>
      post('/b2c/recharge/orders', { mobile: '9876543210', operatorId: 'airtel', planId: 'p299', offerCode });
    const preview = (body) => post('/b2c/offers/preview', body);
    const person = { name: 'Ravi Kumar', age: 30, gender: 'MALE' };
    const contact = { mobile: '9876543210', email: 'ravi@example.com' };
    const search = async (path) =>
      (await ctx.api().get(`/api/v1/b2c/${path}&date=2099-01-01`).expect(200)).body.data[0];

    it('previews the discount without creating an order', async () => {
      await offer('SAVE');
      const res = await preview({ service: 'RECHARGE', code: 'save', planId: 'p299' }).expect(200);
      expect(res.body.data).toMatchObject({ amountPaise: 29900, discountPaise: 2000, totalPaise: 27900 });
      expect(await Order.countDocuments()).toBe(0);
    });

    it('creates the order already discounted, or not at all', async () => {
      await offer('SAVE');
      expect((await recharge('save').expect(201)).body.data).toMatchObject({ offerCode: 'SAVE', totalPaise: 27900 });
      await recharge('NOPE').expect(409);
      expect(await Order.countDocuments()).toBe(1);
    });

    it('keeps a flight quote after a bad code, and discounts every traveller total', async () => {
      await offer('FLY', { service: 'FLIGHT', discountType: 'PERCENT', value: 10 });
      const { quoteId, farePaise } = await search('flights/search?from=DEL&to=BOM');
      const checked = await preview({ service: 'FLIGHT', code: 'FLY', quoteId, travellers: 2 }).expect(200);
      const body = { quoteId, travellers: [person, person], contact };
      await post('/b2c/flights/bookings', { ...body, offerCode: 'NOPE' }).expect(409);
      const booked = await post('/b2c/flights/bookings', { ...body, offerCode: 'FLY' }).expect(201);
      expect(booked.body.data.totalPaise).toBe(farePaise * 2 - Math.floor(farePaise * 0.2));
      expect(booked.body.data.totalPaise).toBe(checked.body.data.totalPaise);
    });

    it('works for buses and bills', async () => {
      await offer('BUS', { service: 'BUS' });
      await offer('BILL', { service: 'BILL' });
      const trip = await search('buses/search?from=Delhi&to=Jaipur');
      const bus = await post('/b2c/buses/bookings', {
        quoteId: trip.quoteId,
        boardingPoint: trip.boardingPoints[0],
        droppingPoint: trip.droppingPoints[0],
        passengers: [{ ...person, seat: 'L7' }],
        contact,
        offerCode: 'BUS',
      }).expect(201);
      expect(bus.body.data.discountPaise).toBe(2000);
      const bill = await post('/b2c/bills/fetch', { billerId: 'mock-electricity', consumerNumber: '102345678' });
      const paid = await post('/b2c/bills/orders', { upiId: 'payer@okaxis', quoteId: bill.body.data.quoteId, offerCode: 'BILL' }).expect(201);
      expect(paid.body.data.discountPaise).toBe(2000);
    });
  });
});

describe('coupons offered for an order', () => {
  it('lists only this service, prices each one and locks those below the minimum', async () => {
    const { Offer } = await import('../src/modules/offers/offer.model.js');
    await Offer.deleteMany({});
    const base = { title: 'Test offer', service: 'RECHARGE', discountType: 'FLAT' };
    await Offer.create([
      { ...base, code: 'SMALL', value: 1000 },
      { ...base, code: 'BIG', value: 5000 },
      { ...base, code: 'LOCKED', value: 9000, minAmountPaise: 50000 },
      { ...base, code: 'OLD', value: 9000, validTill: new Date(Date.now() - 1000) },
      { ...base, code: 'FLIGHTONLY', value: 9000, service: 'FLIGHT' },
    ]);
    const { id } = (await post('/b2c/recharge/orders', { mobile: '9876543210', operatorId: 'airtel', planId: 'p299' }).expect(201)).body.data;
    const list = (await ctx.api().get(`/api/v1/b2c/orders/${id}/offers`).set(customer).expect(200)).body.data;
    expect(list.map((o) => [o.code, o.applicable, o.discountPaise])).toEqual([
      ['BIG', true, 5000],
      ['SMALL', true, 1000],
      ['LOCKED', false, 0],
    ]);
  });
});
