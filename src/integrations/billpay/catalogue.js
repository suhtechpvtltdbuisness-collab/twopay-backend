/* The Bharat Connect (BBPS) categories every channel must list, and the payment rules per channel. */
const NAMES = [
  'Agent Collection', 'Broadband Postpaid', 'Cable TV', 'Clubs and Associations', 'Credit Card', 'Donation', 'DTH',
  'eChallan', 'Education Fees', 'Electricity', 'EV Recharge', 'Fastag', 'Fleet Card Recharge', 'Gas',
  'Housing Society', 'Insurance', 'Landline Postpaid', 'Loan Repayment', 'LPG Gas', 'Mobile Postpaid',
  'Mobile Prepaid', 'Municipal Services', 'Municipal Taxes', 'National Pension System', 'NCMC Recharge',
  'Prepaid Meter', 'Recurring Deposit', 'Rental', 'Subscription', 'Water',
];

// Shorter ids the website already uses in its URLs.
const SHORT_IDS = { 'broadband postpaid': 'broadband', 'landline postpaid': 'landline', 'mobile postpaid': 'postpaid' };

export const categoryId = (name = '') => {
  const lower = name.trim().toLowerCase();
  return SHORT_IDS[lower] ?? lower.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
};

export const CATEGORIES = NAMES.map((name) => ({ id: categoryId(name), name }));

// Website and app (INT/MOB) payments. Internet banking, NEFT and IMPS are disabled by NPCI; cash is for agents.
const ONLINE_MODES = ['UPI', 'Debit Card', 'Credit Card', 'Internet Banking', 'Wallet', 'Prepaid Card'];
const NO_CREDIT = ['Credit Card', 'Wallet', 'Prepaid Card'];

/** The modes a customer may pay this biller with, with the biller's limits in paise (0 means no limit). */
export function paymentModesFor(biller) {
  const restricted = ['credit-card', 'loan-repayment'].includes(biller.category);
  const listed = biller.paymentModes ?? [];
  return ONLINE_MODES.filter((mode) => !(restricted && NO_CREDIT.includes(mode))).flatMap((mode) => {
    if (!listed.length) return [{ name: mode, minPaise: 0, maxPaise: 0 }];
    const found = listed.find((m) => m.name.toLowerCase() === mode.toLowerCase());
    return found ? [{ name: mode, minPaise: found.minPaise, maxPaise: found.maxPaise }] : [];
  });
}

export const DISPOSITIONS = [
  'Transaction Successful, Amount Debited but services not received',
  'Transaction Successful, Amount Debited but Service Disconnected or Service Stopped',
  'Transaction Successful, Amount Debited but Late Payment Surcharge Charges add in next bill',
  'Erroneously paid in wrong account',
  'Duplicate Payment',
  'Erroneously paid the wrong amount',
  'Payment information not received from Biller or Delay in receiving payment information from the Biller',
  'Bill Paid but Amount not adjusted or still showing due amount',
];

/** Options named "... Amount" replace the bill amount; fees and charges are added to it. */
export const optionKind = (name) => (/\bamount$/i.test(name.trim()) ? 'REPLACE' : 'ADD');
