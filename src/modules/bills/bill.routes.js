import { z } from 'zod';
import { defineRoute } from '../../docs/route.js';
import { requestMeta } from '../audit-logs/audit.service.js';
import { DISPOSITIONS } from '../../integrations/billpay/catalogue.js';
import { OFFER_NOTE, isoDate, offerCode, orderView, quoteId, toOrder } from '../orders/order.schema.js';

const TAG = 'B2C Bills';
const auth = { audience: 'b2c' };

const billerId = z.string().min(3).max(40);
const mobile = z.string().regex(/^[6-9]\d{9}$/, 'must be a 10 digit Indian mobile number');
const txnRefId = z.string().trim().regex(/^[A-Za-z0-9]{12,20}$/, 'must be the BBPS transaction id');
const lookupToken = z.string().min(20).max(100);
const otpIssued = z.object({
  requestId: z.string(),
  expiresInSeconds: z.number().int(),
  resendAfterSeconds: z.number().int(),
  devOtp: z.string().optional(),
});
const amountPaise = z.number().int().positive().max(1_000_000_000);
// Field names come from the biller and may contain spaces or dots, so they are values, never object keys.
const params = z.array(z.strictObject({ name: z.string().max(100), value: z.string().max(100) })).max(10);
const details = { billerId, params: params.optional(), consumerNumber: z.string().trim().min(1).max(100).optional(), mobile: mobile.optional() };

const billerRow = z.object({ id: z.string(), category: z.string(), name: z.string(), idLabel: z.string() });
const category = z.object({ id: z.string(), name: z.string(), billerCount: z.number().int(), billers: z.array(billerRow) });
const transaction = z.object({
  orderId: z.string(),
  agentId: z.string(),
  amountPaise: z.number().int(),
  billerId: z.string(),
  billerName: z.string(),
  txnDate: z.string(),
  txnRefId: z.string().nullable(),
  txnStatus: z.string(),
});
const complaintView = z.object({
  complaintId: z.string(),
  // Null when someone other than the customer who raised it tracks the complaint.
  txnRefId: z.string().nullable(),
  disposition: z.string(),
  description: z.string().nullable(),
  status: z.string(),
  assignedTo: z.string().nullable(),
  remarks: z.string().nullable(),
  createdAt: z.string(),
});
const toComplaint = (c) => ({
  complaintId: c.complaintId,
  txnRefId: c.txnRefId,
  disposition: c.disposition,
  description: c.description,
  status: c.status,
  assignedTo: c.assignedTo ?? null,
  remarks: c.remarks ?? null,
  createdAt: c.createdAt.toISOString(),
});

export function billRoutes({ bills, limit }) {
  const route = (method, path, summary, extra) => defineRoute({ method, path, tag: TAG, summary, ...extra });
  const account = (req) => req.auth.account;

  return [
    route('get', '/b2c/bills/categories', 'Bill categories', {
      description:
        'All Bharat Connect categories, each with its own `billers`. `billerCount` 0 (and no billers) means none is available in it yet. A category the network returns that is not in the standard list is added at the end.',
      success: { data: z.array(category) },
      errors: ['SERVICE_UNAVAILABLE'],
      handler: async () => ({ data: await bills.categories() }),
    }),

    route('get', '/b2c/bills/billers', 'Billers in a category', {
      request: { query: z.strictObject({ category: z.string().max(40).optional(), q: z.string().trim().max(60).optional() }) },
      success: { data: z.array(billerRow) },
      errors: ['SERVICE_UNAVAILABLE'],
      handler: async ({ query }) => ({ data: await bills.billers(query) }),
    }),

    route('get', '/b2c/bills/billers/:id', 'Biller fields and rules', {
      description:
        'Build the form from `inputs`. `fetchRequirement` MANDATORY or OPTIONAL: fetch the bill. `quickPay`: the amount can be paid directly. `validationRequirement` MANDATORY: validate before creating the order.',
      request: { params: z.strictObject({ id: billerId }) },
      success: { data: z.looseObject({ id: z.string(), inputs: z.array(z.looseObject({ name: z.string() })) }) },
      errors: ['NOT_FOUND', 'SERVICE_UNAVAILABLE'],
      handler: async ({ params: { id } }) => ({ data: await bills.biller(id) }),
    }),

    route('get', '/b2c/bills/billers/:id/plans', 'Plans of a biller', {
      description: 'Empty when the biller has no plans.',
      request: { params: z.strictObject({ id: billerId }) },
      success: {
        data: z.array(z.object({ id: z.string(), category: z.string(), name: z.string(), amountPaise: z.number().int(), description: z.string() })),
      },
      errors: ['NOT_FOUND', 'BILLER_REJECTED', 'SERVICE_UNAVAILABLE'],
      handler: async ({ params: { id } }) => ({ data: await bills.plans(id) }),
    }),

    route('post', '/b2c/bills/fetch', 'Fetch a bill', {
      description:
        'Send `params` as `[{name, value}]` using the names from the biller (`consumerNumber` is a shortcut for a biller with one field). All money is in paise. `mobile` defaults to the signed-in number.',
      auth,
      middleware: [limit('bill-fetch', 3)],
      request: { body: z.strictObject(details) },
      example: { billerId: 'BSES00000DEL01', params: [{ name: 'Consumer / CA number', value: '102345678' }] },
      success: { data: z.looseObject({ quoteId: z.string(), amountPaise: z.number() }) },
      errors: ['NOT_FOUND', 'INVALID_STATUS_TRANSITION', 'BILLER_REJECTED', 'SERVICE_UNAVAILABLE'],
      handler: async ({ body, req }) => ({ data: await bills.fetchBill(account(req), body, req.ip) }),
    }),

    route('post', '/b2c/bills/validate', 'Validate biller details', {
      description: 'For billers that cannot be fetched but check the number first, such as prepaid. Pass `validationId` when creating the order.',
      auth,
      middleware: [limit('bill-validate', 3)],
      request: { body: z.strictObject(details) },
      example: { billerId: 'JIOP00000NAT01', params: [{ name: 'Mobile Number', value: '9876543210' }] },
      success: {
        data: z.object({ validationId: z.string(), additionalInfo: z.array(z.object({ name: z.string(), value: z.string() })) }),
      },
      errors: ['NOT_FOUND', 'INVALID_STATUS_TRANSITION', 'BILLER_REJECTED', 'SERVICE_UNAVAILABLE'],
      handler: async ({ body, req }) => ({ data: await bills.validate(account(req), body) }),
    }),

    route('post', '/b2c/bills/orders', 'Create a bill payment', {
      description: `Creates an order awaiting payment. Either send \`quoteId\` from fetch, or pay directly with \`billerId\`, \`params\` (or \`validationId\`) and \`amountPaise\` or \`planId\`. \`amountOptions\` are option names from the fetched bill. The receipt is \`GET /b2c/orders/:id\`. ${OFFER_NOTE}`,
      auth,
      request: {
        body: z.strictObject({
          quoteId: quoteId.optional(),
          validationId: quoteId.optional(),
          billerId: billerId.optional(),
          params: params.optional(),
          mobile: mobile.optional(),
          planId: z.string().max(30).optional(),
          amountPaise: amountPaise.optional(),
          amountOptions: z.array(z.string().max(100)).max(10).optional(),
          paymentMode: z.string().max(30).optional(),
          // Bharat Connect needs the payer's real VPA as the Payment Account Info of a UPI payment.
          upiId: z.string().trim().max(100).regex(/^[a-zA-Z0-9._-]{2,256}@[a-zA-Z]{2,64}$/, 'a UPI ID such as name@bank').optional(),
          remitterName: z.string().trim().min(2).max(80).optional(),
          offerCode: offerCode.optional(),
        }),
      },
      example: { quoteId: 'from-fetch', paymentMode: 'UPI' },
      success: { status: 201, message: 'Bill order created', data: orderView },
      errors: ['NOT_FOUND', 'QUOTE_EXPIRED', 'OFFER_NOT_APPLICABLE', 'SERVICE_UNAVAILABLE'],
      handler: async ({ body, req }) => ({ data: toOrder(await bills.createOrder(account(req), body, req.ip)) }),
    }),

    route('get', '/b2c/bills/orders/:id/status', 'Check a bill payment', {
      description: 'For an order still PROCESSING, asks the bill network again. Do not call it more than needed; Bharat Connect suggests 15 minutes after payment.',
      auth,
      middleware: [limit('bill-status', 3)],
      request: { params: z.strictObject({ id: z.string().regex(/^[a-f0-9]{24}$/, 'must be an order id') }) },
      success: { data: orderView },
      errors: ['NOT_FOUND', 'BILLER_REJECTED', 'SERVICE_UNAVAILABLE'],
      handler: async ({ params: { id }, req }) => ({ data: toOrder(await bills.refresh(account(req)._id, id)) }),
    }),

    route('post', '/b2c/bills/lookup/send-otp', 'Send an OTP to search by mobile number', {
      description:
        'Bharat Connect rule: searching transactions, or finding one to complain about, by mobile number needs an OTP sent to that number. `devOtp` appears only for demo numbers.',
      auth,
      middleware: [limit('bill-lookup-otp')],
      request: { body: z.strictObject({ mobile }) },
      example: { mobile: '9876543210' },
      success: { message: 'OTP sent', data: otpIssued },
      errors: ['OTP_COOLDOWN', 'OTP_LIMIT_REACHED', 'SERVICE_UNAVAILABLE'],
      handler: async ({ body, req }) => ({ data: await bills.sendLookupOtp(body.mobile, requestMeta(req)) }),
    }),

    route('post', '/b2c/bills/lookup/verify-otp', 'Verify the mobile number OTP', {
      description: 'Returns `lookupToken`, valid for 15 minutes. Send it with `mobile` to search transactions or register a complaint.',
      auth,
      middleware: [limit('bill-lookup-verify')],
      request: { body: z.strictObject({ requestId: z.string().min(20).max(64), otp: z.string().regex(/^\d{6}$/, 'must be 6 digits') }) },
      example: { requestId: '{{billLookupRequestId}}', otp: '123456' },
      success: { message: 'Mobile number verified', data: z.object({ mobile: z.string(), lookupToken: z.string(), expiresInSeconds: z.number().int() }) },
      errors: ['INVALID_OTP', 'OTP_EXPIRED', 'OTP_ATTEMPTS_EXCEEDED'],
      handler: async ({ body, req }) => ({ data: await bills.verifyLookupOtp(account(req)._id, body) }),
    }),

    route('get', '/b2c/bills/transactions', 'Search bill payments', {
      description:
        'Either `txnRefId` (B-Connect transaction id), or `mobile` + `from` + `to` (YYYY-MM-DD) + `lookupToken` from the mobile number OTP.',
      auth,
      request: {
        query: z
          .strictObject({ txnRefId: txnRefId.optional(), mobile: mobile.optional(), lookupToken: lookupToken.optional(), from: isoDate.optional(), to: isoDate.optional() })
          .refine((q) => q.txnRefId || (q.mobile && q.lookupToken && q.from && q.to), 'send txnRefId, or mobile, lookupToken, from and to'),
      },
      success: { data: z.array(transaction) },
      errors: ['INVALID_OTP', 'SERVICE_UNAVAILABLE'],
      handler: async ({ query, req }) => ({ data: await bills.transactions(account(req)._id, query) }),
    }),

    route('get', '/b2c/bills/complaint-dispositions', 'Complaint reasons', {
      success: { data: z.array(z.string()) },
      handler: async () => ({ data: DISPOSITIONS }),
    }),

    route('post', '/b2c/bills/complaints', 'Register a bill complaint', {
      auth,
      middleware: [limit('bill-complaint', 1)],
      request: {
        body: z
          .strictObject({
            complaintType: z.literal('Transaction').optional(),
            txnRefId,
            disposition: z.enum(DISPOSITIONS),
            description: z.string().trim().min(5).max(250),
            mobile: mobile.optional(),
            lookupToken: lookupToken.optional(),
          })
          .refine((b) => !b.lookupToken === !b.mobile, 'send mobile and lookupToken together'),
      },
      example: { txnRefId: 'CC010000000000000000', disposition: DISPOSITIONS[0], description: 'Paid but the service is not restored' },
      success: { status: 201, message: 'Complaint registered', data: complaintView },
      errors: ['NOT_FOUND', 'INVALID_OTP', 'INVALID_STATUS_TRANSITION', 'BILLER_REJECTED', 'SERVICE_UNAVAILABLE'],
      handler: async ({ body, req }) => ({ data: toComplaint(await bills.complain(account(req), body)) }),
    }),

    route('get', '/b2c/bills/complaints', 'My bill complaints', {
      auth,
      success: { data: z.array(complaintView) },
      handler: async ({ req }) => ({ data: (await bills.complaints(account(req)._id)).map(toComplaint) }),
    }),

    route('get', '/b2c/bills/complaints/:complaintId', 'Track a complaint', {
      auth,
      description: 'Bharat Connect rule: tracked by Complaint ID and type of complaint (Transaction) only, by any signed-in customer. Only the customer who raised it sees the B-Connect Txn ID and description.',
      request: {
        params: z.strictObject({ complaintId: z.string().regex(/^[A-Za-z0-9]{6,30}$/) }),
        query: z.strictObject({ complaintType: z.literal('Transaction').optional() }),
      },
      success: { data: complaintView },
      errors: ['NOT_FOUND', 'BILLER_REJECTED', 'SERVICE_UNAVAILABLE'],
      handler: async ({ params: { complaintId }, req }) => ({
        data: await (async () => {
          const { complaint, own } = await bills.trackComplaint(account(req)._id, complaintId);
          const view = toComplaint(complaint);
          return own ? view : { ...view, txnRefId: null, description: null };
        })(),
      }),
    }),
  ];
}
