import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { decrypt, encrypt } from '../src/integrations/payments/ccavenue.js';
import { Payment } from '../src/modules/payments/payment.model.js';
import { bearer, buildTestApp, connectTestDependencies, customerLogin, disconnectTestDependencies } from './helpers/test-app.js';

const KEY = 'K'.repeat(32);
const gateway = {
  PAYMENT_PROVIDER: 'ccavenue',
  CCAVENUE_MERCHANT_ID: '12345',
  CCAVENUE_ACCESS_CODE: 'ACCESS',
  CCAVENUE_WORKING_KEY: KEY,
};
let ctx;
let me;

const post = (path, body = {}) => ctx.api().post(`/api/v1${path}`).set(bearer(me)).send(body);
const read = async (id) => (await ctx.api().get(`/api/v1/b2c/orders/${id}`).set(bearer(me)).expect(200)).body.data;
const recharge = async () =>
  (await post('/b2c/recharge/orders', { mobile: '9876543210', operatorId: 'airtel', planId: 'p299' }).expect(201)).body.data;

async function start(orderId) {
  const form = (await post(`/b2c/orders/${orderId}/pay`).expect(200)).body.data;
  return { form, request: Object.fromEntries(new URLSearchParams(decrypt(form.fields.encRequest, KEY))) };
}

/** What CCAvenue posts back, from its own origin. */
const answer = (request, extra = {}) =>
  ctx
    .api()
    .post('/api/v1/payments/ccavenue/response')
    .set('Origin', 'https://test.ccavenue.com')
    .type('form')
    .send({
      encResp: encrypt(
        new URLSearchParams({
          order_id: request.order_id,
          order_status: 'Success',
          amount: request.amount,
          currency: 'INR',
          tracking_id: '112233445566',
          bank_ref_no: '998877',
          payment_mode: 'Unified Payments',
          ...extra,
        }).toString(),
        KEY,
      ),
    });

beforeAll(async () => {
  await connectTestDependencies();
  ctx = buildTestApp({ env: { SUPPLIER_PROVIDER: 'mock', ...gateway } });
  me = await customerLogin(ctx);
}, 120_000);
afterAll(disconnectTestDependencies);

describe('CCAvenue payments', () => {
  it('sends the server price and confirms once on a genuine success', async () => {
    const order = await recharge();
    const { form, request } = await start(order.id);
    expect(form.action).toContain('https://test.ccavenue.com/transaction/');
    expect(request).toMatchObject({ merchant_id: '12345', amount: '299.00', currency: 'INR' });

    const back = await answer(request).expect(303);
    expect(back.headers.location).toBe(`http://localhost:5173/account/orders/${order.id}?payment=success`);
    expect((await read(order.id)).status).toBe('CONFIRMED');
    await answer(request).expect(303);
    expect(await Payment.countDocuments({ order: order.id, status: 'SUCCESS' })).toBe(1);
  });

  it('leaves the order unpaid on failure, a changed amount or a forged answer', async () => {
    const order = await recharge();
    const first = await start(order.id);
    expect((await answer(first.request, { order_status: 'Failure' })).headers.location).toContain('payment=failed');
    const second = await start(order.id);
    expect((await answer(second.request, { amount: '1.00' })).headers.location).toContain('payment=failed');
    const forged = await ctx.api().post('/api/v1/payments/ccavenue/response').type('form').send({ encResp: 'deadbeef' });
    expect(forged.headers.location).toContain('payment=invalid');
    expect((await read(order.id)).status).toBe('PENDING_PAYMENT');
  });

  it('pays the bill after the money arrives', async () => {
    const bill = (await post('/b2c/bills/fetch', { billerId: 'mock-electricity', consumerNumber: '102345678' }).expect(200)).body.data;
    const order = (await post('/b2c/bills/orders', { upiId: 'payer@okaxis', quoteId: bill.quoteId }).expect(201)).body.data;
    const back = await answer((await start(order.id)).request);
    expect(back.headers.location).toContain(`/recharge/bills/receipt/${order.id}`);
    const paid = await read(order.id);
    expect(paid.status).toBe('CONFIRMED');
    expect(paid.providerReference).toMatch(/^CC01/);
  });

  it('pays with a prepaid card or a wallet, and needs the payer UPI ID for UPI', async () => {
    const fetchBill = async () => (await post('/b2c/bills/fetch', { billerId: 'mock-electricity', consumerNumber: '102345678' }).expect(200)).body.data;
    await post('/b2c/bills/orders', { quoteId: (await fetchBill()).quoteId, paymentMode: 'UPI', upiId: undefined }).expect(400);
    await post('/b2c/bills/orders', { quoteId: (await fetchBill()).quoteId, paymentMode: 'UPI', upiId: 'no-at-sign' }).expect(400);
    for (const [chosen, ccavenueMode] of [['Prepaid Card', 'Cash Card'], ['Wallet', 'Wallet'], ['Internet Banking', 'Net Banking'], ['Debit Card', 'Debit Card']]) {
      const order = (await post('/b2c/bills/orders', { quoteId: (await fetchBill()).quoteId, paymentMode: chosen }).expect(201)).body.data;
      await answer((await start(order.id)).request, { payment_mode: ccavenueMode, card_name: 'Paytm' });
      expect(await read(order.id)).toMatchObject({ status: 'CONFIRMED', details: { paymentMode: chosen } });
    }
  });

  it('marks money for refund when the price changed while paying', async () => {
    const order = await recharge();
    const { request } = await start(order.id);
    const { Offer } = await import('../src/modules/offers/offer.model.js');
    await Offer.create({ code: 'LATE', title: 'Late', service: 'RECHARGE', discountType: 'FLAT', value: 1000 });
    await post(`/b2c/orders/${order.id}/apply-offer`, { code: 'LATE' }).expect(200);
    expect((await answer(request)).headers.location).toContain('payment=refund');
    expect(await read(order.id)).toMatchObject({ status: 'FAILED', refund: { status: 'PENDING', amountPaise: 29900 } });
  });

  it('never takes live money for test goods', async () => {
    const live = buildTestApp({ env: { SUPPLIER_PROVIDER: 'mock', ...gateway, CCAVENUE_BASE_URL: 'https://secure.ccavenue.com' } });
    const who = bearer(await customerLogin(live, '9876511111'));
    const order = (
      await live.api().post('/api/v1/b2c/recharge/orders').set(who).send({ mobile: '9876543210', operatorId: 'airtel', planId: 'p299' })
    ).body.data;
    await live.api().post(`/api/v1/b2c/orders/${order.id}/pay`).set(who).expect(503);
  });

  it('answers 503 when no gateway is set up', async () => {
    const bare = buildTestApp({ env: { SUPPLIER_PROVIDER: 'mock' } });
    const who = bearer(await customerLogin(bare, '9876522222'));
    await bare.api().post(`/api/v1/b2c/orders/${'a'.repeat(24)}/pay`).set(who).expect(503);
  });
});
