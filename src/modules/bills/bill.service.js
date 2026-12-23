import mongoose from 'mongoose';
import { AppError } from '../../common/errors/app-error.js';
import { hmac, randomDigits, safeEqual } from '../../common/utils/crypto.js';
import { newRequestId } from '../../integrations/billpay/billavenue.js';
import { CATEGORIES, optionKind, paymentModesFor } from '../../integrations/billpay/catalogue.js';
import { Order, offerServiceFor } from '../orders/order.model.js';
import { BillComplaint } from './bill.model.js';

const IMMEDIATE_COMPLAINT = ['fastag', 'dth', 'mobile-prepaid'];
const COMPLAINT_WAIT_MS = 24 * 60 * 60 * 1000;
// After the OTP, the mobile number may be searched for this long.
const LOOKUP_TTL_MS = 15 * 60 * 1000;

const invalid = (field, message) => new AppError('VALIDATION_ERROR', { details: [{ field: `body.${field}`, message }] });
const rupees = (paise) => `Rs ${(paise / 100).toFixed(2)}`;

export function createBillService({ env, logger, billpay, orders, sms, otp }) {
  // A lookup token proves that this customer verified this mobile number by OTP a moment ago.
  const lookupSignature = (customerId, mobile, expires) =>
    hmac(env.OTP_HASH_SECRET, `bill-lookup:${customerId}:${mobile}:${expires}`);

  function lookupMobile(customerId, { mobile, lookupToken }) {
    const [expires, signature] = String(lookupToken ?? '').split('.');
    const valid =
      mobile && Number(expires) > Date.now() && signature && safeEqual(signature, lookupSignature(String(customerId), mobile, expires));
    if (!valid) throw new AppError('INVALID_OTP', { message: 'Verify the mobile number with an OTP first' });
    return mobile;
  }

  /** Bill payments made with this mobile number, by anyone: the OTP proved the number is theirs. */
  // Used inside a trusted filter; the mobile number was checked against a 10 digit pattern by the route.
  const byMobile = (mobile) => ({ $or: [{ 'details.accountMobile': mobile }, { 'details.mobile': mobile }] });

  async function findBiller(id) {
    const biller = (await billpay().billers()).find((b) => b.id === id);
    if (!biller) throw new AppError('NOT_FOUND', { message: 'Biller not found' });
    return biller;
  }

  const visibleInputs = (biller) => biller.inputs.filter((i) => i.visible);

  /** Checks the customer's answers against the biller's own field rules. */
  function readParams(biller, { params, consumerNumber }) {
    const given = new Map(
      (params ?? (consumerNumber ? [{ name: visibleInputs(biller)[0]?.name, value: consumerNumber }] : [])).map((p) => [p.name, p.value]),
    );
    const unknown = [...given.keys()].filter((name) => !biller.inputs.some((i) => i.name === name));
    if (unknown.length) throw invalid('params', `unknown field: ${unknown.join(', ')}`);

    return visibleInputs(biller).flatMap((field) => {
      const value = given.get(field.name)?.trim();
      if (!value) {
        if (field.optional) return [];
        throw invalid('params', `${field.name} is required`);
      }
      const wrong =
        value.length < field.minLength ||
        value.length > field.maxLength ||
        (field.type === 'NUMERIC' && !/^\d+$/.test(value)) ||
        (field.pattern && !safeMatch(field.pattern, value));
      if (wrong) throw invalid('params', `${field.name} is not in the expected format`);
      return [{ name: field.name, value }];
    });
  }

  function safeMatch(pattern, value) {
    try {
      return new RegExp(pattern).test(value);
    } catch {
      return true; // A pattern we cannot read is left for the biller to check.
    }
  }

  const feeFor = (biller, amountPaise) =>
    biller.ccf1 ? Math.floor(((amountPaise * biller.ccf1.percentFee) / 100 + biller.ccf1.flatFeePaise) * 1.18) : 0;

  /** The amount to pay for a fetched bill. The client names options; it never sets their prices. */
  function billedAmount(biller, bill, { amountPaise, amountOptions = [] }) {
    const chosen = amountOptions.map((name) => {
      const option = bill.amountOptions.find((o) => o.name === name);
      if (!option) throw invalid('amountOptions', `${name} is not offered on this bill`);
      return option;
    });
    const replacing = chosen.filter((o) => optionKind(o.name) === 'REPLACE');
    if (replacing.length > 1) throw invalid('amountOptions', 'choose only one alternative amount');
    const added = chosen.filter((o) => optionKind(o.name) === 'ADD').reduce((sum, o) => sum + o.amountPaise, 0);
    const due = (replacing[0]?.amountPaise ?? bill.amountPaise) + added;
    if (amountPaise === undefined || amountPaise === due) return { amountPaise: due, amountTags: chosen };

    const allowed = {
      ANY: true,
      EXACT_AND_ABOVE: amountPaise > due,
      EXACT_AND_BELOW: amountPaise < due,
    }[biller.exactness];
    if (!allowed) throw invalid('amountPaise', 'this biller does not accept a different amount');
    return { amountPaise, amountTags: [] };
  }

  async function consumeFor(kind, customerId, id) {
    const item = await orders.readQuote(kind, id);
    if (item.customerId !== String(customerId)) throw new AppError('QUOTE_EXPIRED');
    return item;
  }

  async function notify(mobile, message, templateId) {
    try {
      await sms?.send({ to: `+91${mobile}`, message, templateId });
    } catch (error) {
      logger.warn({ reason: error.message }, 'Bill SMS was not sent');
    }
  }

  /** Records what the network said. Only a PROCESSING order can change, so repeats are harmless. */
  async function settle(order, result) {
    const changes = {
      ...(result.txnRefId ? { providerReference: result.txnRefId, 'details.txnRefId': result.txnRefId } : {}),
      ...(result.approvalRefNumber ? { 'details.approvalRefNumber': result.approvalRefNumber } : {}),
    };
    if (result.status === 'SUCCESS') changes.status = 'CONFIRMED';
    if (result.status === 'FAILED') {
      changes.status = 'FAILED';
      changes['details.failureReason'] = result.reason ?? 'The biller did not accept the payment';
      changes.refund = { amountPaise: order.amountPaise - order.discountPaise, feePaise: 0, status: 'PENDING' };
    }
    if (!Object.keys(changes).length) return order;
    const updated = await Order.findOneAndUpdate({ _id: order._id, status: 'PROCESSING' }, { $set: changes }, { returnDocument: 'after' });
    if (!updated) return Order.findById(order._id);
    if (updated.status === 'CONFIRMED') {
      const d = updated.details;
      // Must match the DLT-registered template word for word (only the variables change), else the operator drops it:
      // "Your Bharat Connect bill payment of Rs.{#num#} towards {#alp#} Consumer no {#num#} is successful via Bharat Connect.
      //  B-Connect Txn ID: {#alp#}. Payment On: {#alp#}. Payment Mode: {#alp#}. Thank you for using TwoPay. https://twopaygo.com"
      // To the number given for SMS on the payment page, else the account's own.
      // The date and the time both go in the one "Payment On" variable, in IST: 23.12.2026 02:35 PM.
      const txnAt = new Date(d.txnAt);
      const paidDate = txnAt.toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric' }).replaceAll('/', '.');
      const paidTime = txnAt.toLocaleTimeString('en-US', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true });
      const paidOn = `${paidDate} ${paidTime}`;
      const paise = updated.amountPaise - updated.discountPaise;
      const amount = (paise / 100).toFixed(paise % 100 === 0 ? 0 : 2);
      await notify(
        d.mobile || d.accountMobile,
        `Your Bharat Connect bill payment of Rs.${amount} towards ${d.biller} Consumer no ${d.consumerNumber} is successful via Bharat Connect. ` +
          `B-Connect Txn ID: ${updated.providerReference}. Payment On: ${paidOn}. Payment Mode: ${d.paymentMode}. ` +
          'Thank you for using TwoPay. https://twopaygo.com',
        env.SMS_BILL_SUCCESS_TEMPLATE_ID,
      );
    }
    return updated;
  }

  /**
   * Sends a paid order to the biller. `payment` must describe money that has really been collected:
   * { mode, accountInfo, referenceId }. The order is claimed first, so it is never sent twice.
   */
  async function fulfil(order, payment) {
    const claimed = await Order.findOneAndUpdate(
      { _id: order._id, status: 'PENDING_PAYMENT', expiresAt: mongoose.trusted({ $gt: new Date() }) },
      { $set: { status: 'PROCESSING', 'details.txnAt': new Date().toISOString(), 'details.paymentRefId': payment.referenceId } },
      { returnDocument: 'after' },
    );
    if (!claimed) {
      throw new AppError('INVALID_STATUS_TRANSITION', { message: 'The order is not awaiting payment or has expired' });
    }
    const d = claimed.details;
    let result;
    try {
      result = await billpay().pay({
        biller: { id: d.billerId },
        params: d.params,
        mobile: d.mobile,
        device: d.device,
        requestId: d.requestId,
        raw: d.raw,
        remitterName: d.remitterName,
        amountPaise: d.payAmountPaise,
        ccf1Paise: d.convenienceFeePaise,
        amountTags: d.amountTags,
        adhoc: d.adhoc,
        quickPay: d.quickPay,
        payment,
      });
    } catch (error) {
      // The outcome is unknown, so the money is held and the status is checked later. Never resend.
      logger.error({ orderId: String(claimed._id), reason: error.message }, 'Bill payment outcome unknown');
      return claimed;
    }
    return settle(claimed, result);
  }

  return {
    findBiller,
    fulfil,

    async categories() {
      const billers = await billpay().billers();
      const row = (b) => ({ id: b.id, category: b.category, name: b.name, idLabel: visibleInputs(b)[0]?.name ?? 'Consumer number' });
      // A biller in a category outside the standard list still has to be reachable, so its category is added.
      const known = new Set(CATEGORIES.map((c) => c.id));
      const extra = new Map();
      for (const b of billers) if (b.category && !known.has(b.category)) extra.set(b.category, { id: b.category, name: b.categoryName.trim() });
      return [...CATEGORIES, ...extra.values()].map((c) => {
        const inCategory = billers.filter((b) => b.category === c.id).map(row);
        return { ...c, billerCount: inCategory.length, billers: inCategory };
      });
    },

    async billers({ category, q }) {
      const text = q?.toLowerCase();
      return (await billpay().billers())
        .filter((b) => (!category || b.category === category) && (!text || b.name.toLowerCase().includes(text)))
        .map((b) => ({ id: b.id, category: b.category, name: b.name, idLabel: visibleInputs(b)[0]?.name ?? 'Consumer number' }));
    },

    async biller(id) {
      const b = await findBiller(id);
      return {
        id: b.id,
        name: b.name,
        category: b.category,
        categoryName: b.categoryName,
        inputs: visibleInputs(b).map(({ visible: _visible, ...field }) => field),
        fetchRequirement: b.fetch,
        validationRequirement: b.validation,
        quickPay: b.adhoc && b.fetch !== 'MANDATORY',
        exactness: b.exactness,
        hasPlans: b.hasPlans,
        paymentModes: paymentModesFor(b),
      };
    },

    async plans(id) {
      const biller = await findBiller(id);
      return biller.hasPlans ? billpay().plans(id) : [];
    },

    async fetchBill(customer, body, ip) {
      const biller = await findBiller(body.billerId);
      if (biller.fetch === 'NOT_SUPPORTED') {
        throw new AppError('INVALID_STATUS_TRANSITION', { message: 'This biller has no bill to fetch. Pay it directly.' });
      }
      const params = readParams(biller, body);
      const request = { biller, params, mobile: body.mobile ?? customer.mobile.slice(-10), device: { ip }, requestId: newRequestId() };
      const { bill, additionalInfo, raw } = await billpay().fetch(request);
      const convenienceFeePaise = feeFor(biller, bill.amountPaise);
      const shown = {
        ...bill,
        amountOptions: bill.amountOptions.map((o) => ({ ...o, kind: optionKind(o.name) })),
        billerId: biller.id,
        biller: biller.name,
        category: biller.category,
        consumerNumber: params[0]?.value ?? '',
        additionalInfo,
        convenienceFeePaise,
        totalPaise: bill.amountPaise + convenienceFeePaise,
      };
      const { quoteId } = await orders.quote('BILL', {
        ...shown,
        customerId: String(customer._id),
        params,
        mobile: request.mobile,
        requestId: request.requestId,
        raw,
      });
      return { quoteId, ...shown };
    },

    async validate(customer, body) {
      const biller = await findBiller(body.billerId);
      if (biller.validation === 'NOT_SUPPORTED') {
        throw new AppError('INVALID_STATUS_TRANSITION', { message: 'This biller does not support validation' });
      }
      const params = readParams(biller, body);
      const requestId = newRequestId();
      const { additionalInfo } = await billpay().validate({ biller, params, requestId });
      const { quoteId } = await orders.quote('BILL_VALIDATION', {
        customerId: String(customer._id),
        billerId: biller.id,
        params,
        requestId,
      });
      return { validationId: quoteId, additionalInfo };
    },

    /** Creates the order awaiting payment, either from a fetched bill or as a direct (quick) payment. */
    async createOrder(customer, body, ip) {
      const quoted = body.quoteId ? await consumeFor('BILL', customer._id, body.quoteId) : null;
      const checked = body.validationId ? await consumeFor('BILL_VALIDATION', customer._id, body.validationId) : null;
      const billerId = quoted?.billerId ?? checked?.billerId ?? body.billerId;
      if (!billerId) throw invalid('quoteId', 'send quoteId, or billerId with params');
      const biller = await findBiller(billerId);
      const accountMobile = customer.mobile.slice(-10);

      let amount;
      let params;
      let plan = null;
      if (quoted) {
        params = quoted.params;
        amount = billedAmount(biller, quoted, body);
      } else {
        if (!biller.adhoc || biller.fetch === 'MANDATORY') throw invalid('quoteId', 'fetch the bill first');
        if (biller.validation === 'MANDATORY' && !checked) throw invalid('validationId', 'validate the details first');
        params = checked?.params ?? readParams(biller, body);
        if (body.planId) {
          plan = (await billpay().plans(biller.id)).find((p) => p.id === body.planId);
          if (!plan) throw invalid('planId', 'unknown plan');
          // Plan billers carry the chosen plan in a hidden field.
          if (biller.inputs.some((i) => i.name === 'Id' && !i.visible)) params = [...params, { name: 'Id', value: plan.id }];
        } else if (biller.hasPlans) {
          throw invalid('planId', 'choose a plan');
        } else if (!body.amountPaise) {
          throw invalid('amountPaise', 'enter the amount');
        }
        amount = { amountPaise: plan?.amountPaise ?? body.amountPaise, amountTags: [] };
      }

      const convenienceFeePaise = feeFor(biller, amount.amountPaise);
      const total = amount.amountPaise + convenienceFeePaise;
      const modes = paymentModesFor(biller);
      const mode = body.paymentMode ? modes.find((m) => m.name === body.paymentMode) : modes[0];
      if (!mode) throw invalid('paymentMode', 'this payment mode is not allowed for the biller');
      if (mode.name === 'UPI' && !body.upiId) throw invalid('upiId', 'enter your UPI ID');
      if (amount.amountPaise < mode.minPaise || (mode.maxPaise && amount.amountPaise > mode.maxPaise)) {
        throw invalid('amountPaise', `must be within the limits for ${mode.name}`);
      }

      const offer = body.offerCode ? await orders.priceOffer(offerServiceFor('BILL', biller.category), total, body.offerCode) : undefined;
      if (quoted) await orders.takeQuote('BILL', body.quoteId);
      else if (checked) await orders.takeQuote('BILL_VALIDATION', body.validationId);

      const name = [customer.firstName, customer.lastName].filter(Boolean).join(' ');
      return orders.create(customer._id, {
        type: 'BILL',
        amountPaise: total,
        offer,
        isMock: billpay().isMock,
        details: {
          billerId: biller.id,
          biller: biller.name,
          category: biller.category,
          consumerNumber: params[0]?.value ?? '',
          params,
          mobile: quoted?.mobile ?? body.mobile ?? accountMobile,
          accountMobile,
          remitterName: body.remitterName ?? (name || `Customer ${accountMobile}`),
          customerName: quoted?.customerName ?? null,
          billNumber: quoted?.billNumber ?? null,
          billDate: quoted?.billDate ?? null,
          billPeriod: quoted?.billPeriod ?? null,
          dueDate: quoted?.dueDate ?? null,
          payAmountPaise: amount.amountPaise,
          convenienceFeePaise,
          amountTags: amount.amountTags.map(({ name: tag, amountPaise }) => ({ name: tag, amountPaise })),
          plan,
          paymentMode: mode.name,
          ...(mode.name === 'UPI' ? { upiId: body.upiId } : {}),
          channel: billpay().channel,
          // A fetched or validated bill must be paid with the same request id.
          requestId: quoted?.requestId ?? checked?.requestId ?? newRequestId(),
          adhoc: biller.adhoc,
          quickPay: !quoted,
          raw: quoted?.raw ?? {},
          device: { ip },
        },
      });
    },

    /** TEST ONLY: pretends the payment gateway collected the money. Never reaches a live biller. */
    async testPay(order) {
      if (!billpay().isSandbox) throw new AppError('FORBIDDEN');
      const { paymentMode, accountMobile, upiId } = order.details;
      const accountInfo = { UPI: upiId ?? 'success@upi', Wallet: `TestWallet|${accountMobile}` }[paymentMode] ?? '1111|TESTBANK';
      return fulfil(order, { mode: paymentMode, accountInfo, referenceId: `TEST${randomDigits(12)}` });
    },

    async refresh(customerId, id) {
      const order = await orders.getOwn(customerId, id);
      if (order.type !== 'BILL') throw new AppError('NOT_FOUND', { message: 'Bill payment not found' });
      if (order.status !== 'PROCESSING') return order;
      return settle(order, await billpay().status(order.details.requestId));
    },

    sendLookupOtp(mobile, meta) {
      return otp.send({ countryCode: '+91', mobile }, meta);
    },

    async verifyLookupOtp(customerId, { requestId, otp: code }) {
      const record = await otp.verify({ requestId, otp: code });
      const expires = String(Date.now() + LOOKUP_TTL_MS);
      return {
        mobile: record.mobile,
        lookupToken: `${expires}.${lookupSignature(String(customerId), record.mobile, expires)}`,
        expiresInSeconds: LOOKUP_TTL_MS / 1000,
      };
    },

    /** By B-Connect transaction id (own payments), or by an OTP verified mobile number and a date range. */
    transactions(customerId, { txnRefId, mobile, from, to, lookupToken }) {
      const range = {};
      if (from) range.$gte = new Date(`${from}T00:00:00+05:30`);
      if (to) range.$lte = new Date(`${to}T23:59:59.999+05:30`);
      const who = txnRefId
        ? { customer: customerId, providerReference: txnRefId }
        : byMobile(lookupMobile(customerId, { mobile, lookupToken }));
      // Every value here was validated by the route. Mongoose trusts one level at a time.
      return Order.find(
        mongoose.trusted({
          ...who,
          type: 'BILL',
          status: mongoose.trusted({ $ne: 'PENDING_PAYMENT' }),
          ...(from || to ? { createdAt: mongoose.trusted(range) } : {}),
        }),
      )
        .sort({ createdAt: -1 })
        .limit(50)
        .then((found) =>
          found.map((o) => ({
            orderId: String(o._id),
            agentId: billpay().agentId,
            amountPaise: o.amountPaise - o.discountPaise,
            billerId: o.details.billerId,
            billerName: o.details.biller,
            txnDate: o.details.txnAt ?? o.createdAt.toISOString(),
            txnRefId: o.providerReference ?? null,
            txnStatus: o.status === 'CONFIRMED' ? 'SUCCESS' : o.status === 'FAILED' ? 'FAILURE' : 'PENDING',
          })),
        );
    },

    async complain(customer, { txnRefId, disposition, description, mobile, lookupToken }) {
      // A payment found by the OTP verified mobile number may have been made from another account.
      const owner = lookupToken
        ? byMobile(lookupMobile(customer._id, { mobile, lookupToken }))
        : { customer: customer._id };
      const order = await Order.findOne(mongoose.trusted({ ...owner, type: 'BILL', providerReference: txnRefId }));
      if (!order) throw new AppError('NOT_FOUND', { message: 'Transaction not found' });
      const waiting = Date.now() - new Date(order.details.txnAt).getTime() < COMPLAINT_WAIT_MS;
      if (!billpay().isSandbox && waiting && !IMMEDIATE_COMPLAINT.includes(order.details.category)) {
        throw new AppError('INVALID_STATUS_TRANSITION', { message: 'A complaint can be raised 24 hours after the payment' });
      }
      const registered = await billpay().complain({ txnRefId, disposition, description });
      const complaint = await BillComplaint.create({
        ...registered,
        customer: customer._id,
        order: order._id,
        txnRefId,
        disposition,
        description,
      });
      await notify(
        order.details.mobile || order.details.accountMobile,
        `Your Bharat Connect (BBPS) bill payment complaint has been registered successfully for B-Connect Txn ID ${txnRefId}. ` +
          `Your Complaint ID is ${complaint.complaintId}. You can track the status of your complaint using your Complaint ID at ` +
          'https://customer.twopaygo.com/recharge/bills/complaints/track. - TwoPay',
        env.SMS_COMPLAINT_TEMPLATE_ID,
      );
      return complaint;
    },

    complaints: (customerId) => BillComplaint.find({ customer: customerId }).sort({ createdAt: -1 }).limit(50),

    // Bharat Connect tracks a complaint by its ID and type alone, so it is found whoever raised it.
    // `own` says whether the caller raised it; the route hides the Txn ID and description otherwise.
    async trackComplaint(customerId, complaintId) {
      const complaint = await BillComplaint.findOne({ complaintId });
      if (!complaint) throw new AppError('NOT_FOUND', { message: 'Complaint not found' });
      const latest = await billpay().track(complaintId);
      complaint.set({ status: latest.status, remarks: latest.remarks, assignedTo: latest.assignedTo ?? complaint.assignedTo });
      await complaint.save();
      return { complaint, own: String(complaint.customer) === String(customerId) };
    },
  };
}
