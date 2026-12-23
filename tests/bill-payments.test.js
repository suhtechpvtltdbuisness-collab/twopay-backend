import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { createBillAvenue, decrypt, encrypt, newRequestId } from '../src/integrations/billpay/billavenue.js';
import { bearer, buildTestApp, connectTestDependencies, customerLogin, disconnectTestDependencies, lastOtp } from './helpers/test-app.js';

let ctx;
let me;
let other;

const get = (path, who = me) => ctx.api().get(`/api/v1${path}`).set(bearer(who));
const post = (path, body = {}, who = me) => ctx.api().post(`/api/v1${path}`).set(bearer(who)).send(body);
const uat = ['a', 'a b', 'a b c', 'a b c d', 'a b c d e'].map((name, i) => ({ name, value: String((i + 1) * 10) }));
const fetchBill = async (billerId, extra) => (await post('/b2c/bills/fetch', { billerId, ...extra }).expect(200)).body.data;
const order = async (body) => (await post('/b2c/bills/orders', { upiId: 'payer@okaxis', ...body }).expect(201)).body.data;
const confirm = async (id) => (await post(`/b2c/orders/${id}/test-confirm`).expect(200)).body.data;

beforeAll(async () => {
  await connectTestDependencies();
  ctx = buildTestApp({ env: { SUPPLIER_PROVIDER: 'mock', SMS_COMPLAINT_TEMPLATE_ID: '1777179768857378090' } });
  me = await customerLogin(ctx);
  other = await customerLogin(ctx, '9876500000');
}, 120_000);
afterAll(disconnectTestDependencies);

describe('bill payments (mock network)', () => {
  it('lists every category and the fields of a biller', async () => {
    const categories = (await get('/b2c/bills/categories').expect(200)).body.data;
    // The 30 standard categories, plus E-Notice, which one UAT test biller brings in.
    expect(categories).toHaveLength(31);
    expect(categories.at(-1)).toMatchObject({ id: 'e-notice', billerCount: 1 });
    // Every category carries its own billers, so a client can show them grouped without a second call.
    expect(categories.every((c) => c.billers.length === c.billerCount)).toBe(true);
    expect(categories.flatMap((c) => c.billers.map((b) => b.id))).toContain('OTME00005XXZ43');
    const biller = (await get('/b2c/bills/billers/OTME00005XXZ43').expect(200)).body.data;
    expect(biller.inputs.map((i) => i.name)).toEqual(uat.map((p) => p.name));
    expect(biller.paymentModes.map((m) => m.name)).not.toContain('Cash');
  });

  it('fetches, pays once, receipts, searches and takes a complaint', async () => {
    const bill = await fetchBill('OTME00005XXZ43', { params: uat });
    const created = await order({ quoteId: bill.quoteId, amountOptions: ['Late Payment Fee'], paymentMode: 'UPI' });
    expect(created.amountPaise).toBe(bill.amountPaise + 4000);

    const paid = await confirm(created.id);
    expect(paid.status).toBe('CONFIRMED');
    expect(paid.providerReference).toMatch(/^CC01\d{16}$/);
    expect(paid.details.approvalRefNumber).toBeTruthy();
    await post(`/b2c/orders/${created.id}/test-confirm`).expect(409);
    expect(ctx.outbox.sms.at(-1).message).toContain(paid.providerReference);

    const found = (await get(`/b2c/bills/transactions?txnRefId=${paid.providerReference}`).expect(200)).body.data;
    expect(found).toHaveLength(1);
    expect((await get(`/b2c/bills/transactions?txnRefId=${paid.providerReference}`, other)).body.data).toEqual([]);

    const reasons = (await get('/b2c/bills/complaint-dispositions').expect(200)).body.data;
    const body = { txnRefId: paid.providerReference, disposition: reasons[0], description: 'Not credited yet' };
    await post('/b2c/bills/complaints', body, other).expect(404);
    const { complaintId } = (await post('/b2c/bills/complaints', body).expect(201)).body.data;
    // The customer is told by SMS, in the DLT registered wording and with its template ID.
    expect(ctx.outbox.sms.at(-1)).toMatchObject({
      templateId: '1777179768857378090',
      message: `Your Bharat Connect (BBPS) bill payment complaint has been registered successfully for B-Connect Txn ID ${paid.providerReference}. Your Complaint ID is ${complaintId}. You can track the status of your complaint using your Complaint ID at https://customer.twopaygo.com/recharge/bills/complaints/track. - TwoPay`,
    });
    expect((await get(`/b2c/bills/complaints/${complaintId}`).expect(200)).body.data.status).toBe('ASSIGNED');
    // Anyone can track by Complaint ID, but only the customer who raised it sees the Txn ID.
    const byOther = (await get(`/b2c/bills/complaints/${complaintId}`, other).expect(200)).body.data;
    expect(byOther).toMatchObject({ complaintId, status: 'ASSIGNED', disposition: reasons[0], txnRefId: null, description: null });
    await get('/b2c/bills/complaints/CC0000000000000', other).expect(404);
  });

  it('searches and takes a complaint by an OTP verified mobile number', async () => {
    const paid = await confirm((await order({ billerId: 'OTNS00005XXZ43', params: uat, amountPaise: 5000, mobile: '9123456780' })).id);
    // The SMS receipt goes to the number given for SMS, with the B-Connect Txn ID.
    expect(ctx.outbox.sms.at(-1)).toMatchObject({ to: '+919123456780', message: expect.stringMatching(new RegExp(`^Your Bharat Connect bill payment of Rs\\.\\d+(\\.\\d{2})? towards .+ Consumer no .+ is successful via Bharat Connect\\. B-Connect Txn ID: ${paid.providerReference}\\. Payment On: \\d{2}\\.\\d{2}\\.\\d{4} \\d{2}:\\d{2} (AM|PM)\\. Payment Mode: .+\\. Thank you for using TwoPay\\. https://twopaygo\\.com$`)) });
    const today = new Date().toISOString().slice(0, 10);
    const search = (who, extra) => get(`/b2c/bills/transactions?mobile=9123456780&from=${today}&to=${today}${extra}`, who);

    await search(other, '&lookupToken=00000000000000000000.bad').expect(400);
    const { requestId } = (await post('/b2c/bills/lookup/send-otp', { mobile: '9123456780' }, other).expect(200)).body.data;
    expect(ctx.outbox.sms.at(-1).to).toContain('9123456780');
    await post('/b2c/bills/lookup/verify-otp', { requestId, otp: '000000' }, other).expect(400);
    const verified = (await post('/b2c/bills/lookup/verify-otp', { requestId, otp: lastOtp(ctx) }, other).expect(200)).body.data;
    // The token belongs to the customer who verified the number.
    await search(me, `&lookupToken=${verified.lookupToken}`).expect(400);

    const found = (await search(other, `&lookupToken=${verified.lookupToken}`).expect(200)).body.data;
    expect(found.map((t) => t.txnRefId)).toContain(paid.providerReference);
    expect(Object.keys(found[0])).toEqual(expect.arrayContaining(['agentId', 'amountPaise', 'billerName', 'txnDate', 'txnRefId', 'txnStatus']));

    const reason = (await get('/b2c/bills/complaint-dispositions')).body.data[1];
    const body = { complaintType: 'Transaction', txnRefId: paid.providerReference, disposition: reason, description: 'Service stopped' };
    await post('/b2c/bills/complaints', body, other).expect(404);
    const complaint = (await post('/b2c/bills/complaints', { ...body, mobile: '9123456780', lookupToken: verified.lookupToken }, other).expect(201)).body.data;
    expect(complaint.assignedTo).toBeTruthy();
    const tracked = (await get(`/b2c/bills/complaints/${complaint.complaintId}?complaintType=Transaction`, other).expect(200)).body.data;
    expect(tracked).toMatchObject({ complaintId: complaint.complaintId, status: 'ASSIGNED' });
  });

  it('refuses a changed amount, bad fields and someone else’s quote', async () => {
    const bill = await fetchBill('BSES00000DEL01', { consumerNumber: '102345678' });
    await post('/b2c/bills/orders', { upiId: 'payer@okaxis', quoteId: bill.quoteId }, other).expect(410);
    await post('/b2c/bills/orders', { upiId: 'payer@okaxis', quoteId: bill.quoteId, amountPaise: 100 }).expect(400);
    await post('/b2c/bills/orders', { upiId: 'payer@okaxis', quoteId: bill.quoteId, paymentMode: 'Cash' }).expect(400);
    await post('/b2c/bills/fetch', { billerId: 'BSES00000DEL01', params: [] }).expect(400);
    await post('/b2c/bills/orders', { upiId: 'payer@okaxis', billerId: 'BSES00000DEL01', amountPaise: 100 }).expect(400);
    await order({ quoteId: bill.quoteId });
  });

  it('pays directly, requires validation where the biller does, and adds the fee', async () => {
    const quick = await order({ billerId: 'OTNS00005XXZ43', params: uat, amountPaise: 12300 });
    expect((await confirm(quick.id)).status).toBe('CONFIRMED');

    const params = [{ name: 'Mobile Number', value: '9876543210' }];
    await post('/b2c/bills/orders', { upiId: 'payer@okaxis', billerId: 'JIOP00000NAT01', params, planId: '1' }).expect(400);
    const { validationId } = (await post('/b2c/bills/validate', { billerId: 'JIOP00000NAT01', params }).expect(200)).body.data;
    expect((await order({ validationId, planId: '1' })).amountPaise).toBe(29900);

    const card = [{ name: 'Last 4 Digits of Card Number', value: '1234' }];
    const ncmc = await order({ billerId: 'NCMC00000NAT01', params: card, amountPaise: 100000 });
    expect(ncmc.details.convenienceFeePaise).toBe(1770);
    expect(ncmc.amountPaise).toBe(101770);
  });

  it('marks a failed payment for refund and settles a pending one later', async () => {
    const failed = await confirm((await order({ quoteId: (await fetchBill('DJBW00000DEL01', { consumerNumber: '12348888' })).quoteId })).id);
    expect(failed).toMatchObject({ status: 'FAILED', refund: { status: 'PENDING' } });

    const pending = await confirm((await order({ quoteId: (await fetchBill('IGLG00000DEL01', { consumerNumber: '12349999' })).quoteId })).id);
    expect(pending.status).toBe('PROCESSING');
    const later = (await get(`/b2c/bills/orders/${pending.id}/status`).expect(200)).body.data;
    expect(later.status).toBe('CONFIRMED');
  });
});

describe('BillAvenue adapter', () => {
  const env = {
    BILLAVENUE_BASE_URL: 'https://stgapi.billavenue.com/billpay',
    BILLAVENUE_ACCESS_CODE: 'CODE',
    BILLAVENUE_WORKING_KEY: 'a'.repeat(32),
    BILLAVENUE_IV: '000102030405060708090a0b0c0d0e0f',
    BILLAVENUE_INSTITUTE_ID: 'TP07',
    BILLAVENUE_AGENT_ID: 'AGENT',
    BILLAVENUE_DEVICE_MAC: '01-23-45-67-89-ab',
  };
  const seal = (body) => encrypt(JSON.stringify(body), env.BILLAVENUE_WORKING_KEY, env.BILLAVENUE_IV);
  const open = (hex) => JSON.parse(decrypt(hex, env.BILLAVENUE_WORKING_KEY, env.BILLAVENUE_IV));
  const adapter = (reply, sent = []) =>
    createBillAvenue(env, {
      logger: { error() {} },
      http: async (url, options) => {
        sent.push({ url, options });
        return { text: async () => seal(reply) };
      },
    });

  it('builds a 35 character request id', () => {
    expect(newRequestId(new Date('2026-12-08T05:30:00Z'))).toMatch(/^[A-Z0-9]{27}63421100$/);
  });

  it('sends an encrypted payment and reads the answer', async () => {
    const sent = [];
    const result = await adapter({ responseCode: '000', responseReason: 'Successful', txnRefId: 'CC01X', approvalRefNumber: '1' }, sent).pay({
      biller: { id: 'B1' },
      params: [{ name: 'a b', value: '20' }],
      mobile: '9898990084',
      device: { ip: '1.2.3.4' },
      requestId: 'R'.repeat(35),
      amountPaise: 100,
      remitterName: 'Ravi',
      payment: { mode: 'UPI', accountInfo: 'success@upi', referenceId: 'PG1' },
    });
    expect(result).toMatchObject({ status: 'SUCCESS', txnRefId: 'CC01X' });
    const query = sent[0].url.searchParams;
    expect(query.get('requestId')).toBe('R'.repeat(35));
    expect(open(query.get('encRequest'))).toMatchObject({
      paymentRefId: 'PG1',
      customerInfo: { REMITTER_NAME: 'Ravi' },
      inputParams: { input: [{ paramName: 'a b', paramValue: '20' }] },
      amountInfo: { amount: '100', currency: '356' },
    });
  });

  it('turns a network refusal into BILLER_REJECTED', async () => {
    const reply = { responseCode: '001', errorInfo: { error: [{ errorCode: 'BFR001', errorMessage: 'No bill due' }] } };
    await expect(
      adapter(reply).fetch({ biller: { id: 'B1' }, params: [], mobile: '9898990084', device: { ip: '1.2.3.4' }, requestId: 'R' }),
    ).rejects.toMatchObject({ code: 'BILLER_REJECTED', message: 'No bill due' });
  });
});
