import mongoose from 'mongoose';
import { AppError } from '../../common/errors/app-error.js';
import { randomDigits } from '../../common/utils/crypto.js';
import { paymentModesFor } from '../../integrations/billpay/catalogue.js';
import { Order } from '../orders/order.model.js';
import { Payment } from './payment.model.js';

const PAY_WINDOW_MS = 15 * 60 * 1000;

// CCAvenue's payment_mode to the Bharat Connect payment mode. CCAvenue calls prepaid instruments cash cards.
const MODES = {
  'unified payments': 'UPI', upi: 'UPI', 'debit card': 'Debit Card', 'credit card': 'Credit Card', 'net banking': 'Internet Banking',
  'internet banking': 'Internet Banking', wallet: 'Wallet', 'cash card': 'Prepaid Card', 'prepaid card': 'Prepaid Card',
};

/**
 * The Payment Account Info Bharat Connect wants for each mode (BillAvenue API spec): the payer's VPA for UPI,
 * WalletName|MobileNo for a wallet, and txnReferenceId|txnReferenceId for cards and internet banking.
 * Returns null when it cannot be given truthfully.
 */
function accountInfoFor(mode, order, answer) {
  if (mode === 'UPI') return order.details.upiId ?? null;
  if (mode === 'Wallet') return `${(answer.cardName || 'CCAvenue').replace(/\|/g, ' ')}|${order.details.accountMobile}`;
  return `${answer.bankRefNo || answer.trackingId}|${answer.trackingId}`;
}

export function createPaymentService({ env, logger, gateway, billpay, bills, orders }) {
  /** Real money may only buy real things, and test money must never pay a real bill. */
  function assertMatching(order) {
    const goodsAreTest = order.type === 'BILL' ? billpay().isSandbox : order.isMock;
    if (goodsAreTest !== gateway.isSandbox) {
      throw new AppError('SERVICE_UNAVAILABLE', { message: 'Online payment is not available for this order' });
    }
  }

  const redirect = (order, result) => {
    const base = env.WEB_APP_URL.replace(/\/$/, '');
    if (!order) return `${base}/account/payments?payment=${result}`;
    const path = order.type === 'BILL' ? `/recharge/bills/receipt/${order._id}` : `/account/orders/${order._id}`;
    return `${base}${path}?payment=${result}`;
  };

  /** Money was collected but cannot be used: record that it has to go back. */
  async function refundDue(payment, order, reason) {
    payment.status = 'REFUND_DUE';
    await payment.save();
    await Order.updateOne(
      { _id: order._id, status: 'PENDING_PAYMENT' },
      {
        $set: {
          status: 'FAILED',
          'details.failureReason': reason,
          refund: { amountPaise: payment.amountPaise, feePaise: 0, status: 'PENDING' },
        },
      },
    );
    logger.error({ gatewayOrderId: payment.gatewayOrderId, reason }, 'Payment must be refunded');
    return redirect(order, 'refund');
  }

  async function complete(payment, order, answer) {
    if (order.status !== 'PENDING_PAYMENT') return refundDue(payment, order, 'The order had already been closed');
    if (order.amountPaise - order.discountPaise !== payment.amountPaise) {
      return refundDue(payment, order, 'The price changed while paying');
    }
    // The money is in, so a slow payment page must not let the order lapse.
    await Order.updateOne({ _id: order._id, status: 'PENDING_PAYMENT' }, { expiresAt: new Date(Date.now() + PAY_WINDOW_MS) });

    try {
      if (order.type !== 'BILL') {
        await orders.confirmPaid(order.customer, order._id, answer.trackingId);
        return redirect(order, 'success');
      }
      const mode = MODES[answer.paymentMode?.toLowerCase()];
      const biller = await bills.findBiller(order.details.billerId);
      if (!paymentModesFor(biller).some((m) => m.name === mode)) {
        return refundDue(payment, order, `${answer.paymentMode} is not allowed for this biller`);
      }
      await Order.updateOne({ _id: order._id }, { $set: { 'details.paymentMode': mode } });
      const accountInfo = accountInfoFor(mode, order, answer);
      if (!accountInfo) return refundDue(payment, order, 'The UPI ID was not given for this payment');
      await bills.fulfil(await Order.findById(order._id), { mode, accountInfo, referenceId: answer.trackingId });
      return redirect(order, 'success');
    } catch (error) {
      return refundDue(payment, order, error instanceof AppError ? error.message : 'The order could not be completed');
    }
  }

  return {
    async start(customer, orderId) {
      if (!gateway) throw new AppError('SERVICE_UNAVAILABLE', { message: 'Online payment is not set up yet' });
      const order = await orders.getOwn(customer._id, orderId);
      assertMatching(order);
      const claimed = await Order.findOneAndUpdate(
        { _id: order._id, status: 'PENDING_PAYMENT', expiresAt: mongoose.trusted({ $gt: new Date() }) },
        { expiresAt: new Date(Date.now() + PAY_WINDOW_MS) },
        { returnDocument: 'after' },
      );
      const amountPaise = order.amountPaise - order.discountPaise;
      if (!claimed || amountPaise <= 0) {
        throw new AppError('INVALID_STATUS_TRANSITION', { message: 'The order is not awaiting payment or has expired' });
      }
      const payment = await Payment.create({
        gatewayOrderId: `${order.reference.replaceAll('-', '')}${randomDigits(4)}`,
        order: order._id,
        customer: customer._id,
        amountPaise,
      });
      return gateway.checkout({
        orderId: payment.gatewayOrderId,
        amountPaise,
        mobile: customer.mobile.slice(-10),
        name: [customer.firstName, customer.lastName].filter(Boolean).join(' '),
        email: customer.email,
        paymentMode: order.details.paymentMode,
      });
    },

    /** Handles CCAvenue's answer and returns where to send the browser. Safe to repeat. */
    async receive(encResp) {
      let answer;
      try {
        answer = gateway.read(String(encResp));
      } catch {
        logger.warn('Unreadable payment response ignored');
        return redirect(null, 'invalid');
      }
      const existing = await Payment.findOne({ gatewayOrderId: String(answer.orderId) });
      if (!existing) return redirect(null, 'invalid');

      const paid = answer.success && answer.currency === 'INR' && answer.amountPaise === existing.amountPaise;
      // Only the first answer for an attempt is acted on.
      const payment = await Payment.findOneAndUpdate(
        { _id: existing._id, status: 'INITIATED' },
        {
          status: paid ? 'SUCCESS' : 'FAILED',
          trackingId: answer.trackingId,
          bankRefNo: answer.bankRefNo,
          paymentMode: answer.paymentMode,
          gatewayStatus: answer.status,
        },
        { returnDocument: 'after' },
      );
      const order = await Order.findById(existing.order);
      if (!payment) return redirect(order, existing.status === 'SUCCESS' ? 'success' : 'failed');
      if (!paid) return redirect(order, 'failed');
      return complete(payment, order, answer);
    },
  };
}
