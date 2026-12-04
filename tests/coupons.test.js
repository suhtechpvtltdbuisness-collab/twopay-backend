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
});
