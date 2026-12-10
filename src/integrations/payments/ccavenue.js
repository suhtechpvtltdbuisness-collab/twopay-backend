/*
 * CCAvenue hosted payment page ("non-seamless" redirect). The browser posts an encrypted request
 * to CCAvenue, and CCAvenue posts an encrypted answer back to our response URL.
 * Written to the standard CCAvenue integration kit; not yet run with real merchant keys.
 */
import { createCipheriv, createDecipheriv, createHash } from 'node:crypto';

const IV = Buffer.from(Array.from({ length: 16 }, (_, i) => i));
const keyOf = (workingKey) => createHash('md5').update(workingKey).digest();

export function encrypt(text, workingKey) {
  const cipher = createCipheriv('aes-128-cbc', keyOf(workingKey), IV);
  return Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]).toString('hex');
}

export function decrypt(hex, workingKey) {
  const decipher = createDecipheriv('aes-128-cbc', keyOf(workingKey), IV);
  return Buffer.concat([decipher.update(Buffer.from(hex, 'hex')), decipher.final()]).toString('utf8');
}

// Opens CCAvenue on the method chosen on the bill page. A prepaid card is paid on CCAvenue's card
// pages, so that mode opens CCAvenue without a preset tab.
const PAYMENT_OPTIONS = { UPI: 'OPTUPI', 'Debit Card': 'OPTDBCRD', 'Credit Card': 'OPTCRDC', 'Internet Banking': 'OPTNBK', Wallet: 'OPTWLT' };

/** Returns null when CCAvenue is not configured; callers then answer 503. */
export function createCcAvenue(env) {
  if (env.PAYMENT_PROVIDER !== 'ccavenue') return null;
  const base = env.CCAVENUE_BASE_URL.replace(/\/$/, '');
  const responseUrl = `${env.API_BASE_URL.replace(/\/$/, '')}/api/v1/payments/ccavenue/response`;
  return {
    isSandbox: new URL(base).hostname.startsWith('test.'),

    /** The form the browser must post to CCAvenue. */
    checkout({ orderId, amountPaise, mobile, name, email, paymentMode }) {
      const request = new URLSearchParams({
        merchant_id: env.CCAVENUE_MERCHANT_ID,
        order_id: orderId,
        currency: 'INR',
        amount: (amountPaise / 100).toFixed(2),
        redirect_url: responseUrl,
        cancel_url: responseUrl,
        language: 'EN',
        billing_tel: mobile,
        ...(name ? { billing_name: name } : {}),
        ...(email ? { billing_email: email } : {}),
        ...(PAYMENT_OPTIONS[paymentMode] ? { payment_option: PAYMENT_OPTIONS[paymentMode] } : {}),
      });
      return {
        action: `${base}/transaction/transaction.do?command=initiateTransaction`,
        fields: { encRequest: encrypt(request.toString(), env.CCAVENUE_WORKING_KEY), access_code: env.CCAVENUE_ACCESS_CODE },
      };
    },

    /** Reads CCAvenue's answer. Throws if it was not encrypted with our working key. */
    read(encResp) {
      const answer = Object.fromEntries(new URLSearchParams(decrypt(encResp, env.CCAVENUE_WORKING_KEY)));
      return {
        orderId: answer.order_id,
        success: answer.order_status === 'Success',
        status: answer.order_status,
        amountPaise: Math.round(Number(answer.mer_amount || answer.amount) * 100),
        currency: answer.currency,
        trackingId: answer.tracking_id,
        bankRefNo: answer.bank_ref_no,
        paymentMode: answer.payment_mode,
        // The card network, bank or wallet the customer used, such as Paytm for a wallet.
        cardName: answer.card_name,
      };
    },
  };
}
