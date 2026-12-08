/*
 * MOCK Bharat Connect simulator. Every bill is invented and nothing is paid anywhere.
 * It has the same shape as the BillAvenue adapter.
 *
 * To try the other outcomes, make the first field end in 8888 (payment fails) or
 * 9999 (payment stays pending until its status is checked).
 */
import { randomDigits } from '../../common/utils/crypto.js';
import { CATEGORIES, categoryId } from './catalogue.js';

const input = (name, extra = {}) => ({
  name, type: 'ALPHANUMERIC', optional: false, minLength: 1, maxLength: 30, pattern: null, options: [], visible: true, ...extra,
});

const biller = (id, categoryName, name, inputs, extra = {}) => ({
  id, name, category: categoryId(categoryName), categoryName, inputs, adhoc: false, fetch: 'MANDATORY',
  validation: 'NOT_SUPPORTED', exactness: 'EXACT', hasPlans: false, paymentModes: [], ccf1: null, ...extra,
});

const simple = [
  ['mock-electricity', 'Electricity', 'BSES Rajdhani', 'Consumer / CA number'],
  ['mock-water', 'Water', 'Delhi Jal Board', 'KNO / Consumer ID'],
  ['mock-gas', 'Gas', 'Indraprastha Gas', 'BP number'],
  ['mock-broadband', 'Broadband Postpaid', 'Airtel Broadband', 'Account ID'],
  ['mock-landline', 'Landline Postpaid', 'BSNL Landline', 'Landline number'],
  ['mock-postpaid', 'Mobile Postpaid', 'Airtel Postpaid', 'Mobile number'],
  ['mock-dth', 'DTH', 'Tata Play', 'Subscriber ID'],
  ['mock-fastag', 'Fastag', 'ICICI Bank FASTag', 'Vehicle registration'],
  ['mock-insurance', 'Insurance', 'LIC', 'Policy number'],
].map(([id, category, name, label]) => biller(id, category, name, [input(label, { minLength: 3 })]));

const uatInputs = ['a', 'a b', 'a b c', 'a b c d', 'a b c d e'].map((name) => input(name));

const BILLERS = [
  ...simple,
  // The two test billers Bharat Connect asks to see during front-end approval.
  biller('OTME00005XXZ43', 'Electricity', 'OTME Test Biller (Fetch and Pay)', uatInputs, { exactness: 'ANY' }),
  biller('OTNS00005XXZ43', 'Electricity', 'OTNS Test Biller (Quick Pay)', uatInputs, {
    fetch: 'NOT_SUPPORTED', adhoc: true, exactness: 'ANY',
  }),
  ...[['mock-prepaid', 'Jio Prepaid'], ['mock-prepaid-airtel', 'Airtel Prepaid'], ['mock-prepaid-vi', 'Vi Prepaid'], ['mock-prepaid-bsnl', 'BSNL Prepaid']].map(
    ([id, name]) => biller(
      id, 'Mobile Prepaid', name,
      [input('Mobile Number', { type: 'NUMERIC', minLength: 10, maxLength: 10, pattern: '^[6-9][0-9]{9}$' })],
      { fetch: 'NOT_SUPPORTED', validation: 'MANDATORY', adhoc: true, hasPlans: true },
    ),
  ),
  biller('mock-ncmc', 'NCMC Recharge', 'Mock Metro Card', [input('Last 4 Digits of Card Number', { type: 'NUMERIC', minLength: 4, maxLength: 4 })], {
    fetch: 'NOT_SUPPORTED', adhoc: true, exactness: 'ANY', ccf1: { percentFee: 1, flatFeePaise: 500 },
  }),
];

const PLANS = [
  { id: '1', category: '28 days', name: 'Rs 299', amountPaise: 29900, description: '1.5 GB/day, unlimited calls' },
  { id: '2', category: '84 days', name: 'Rs 719', amountPaise: 71900, description: '1.5 GB/day, unlimited calls' },
];

const OPTIONS = [
  { name: 'Late Payment Fee', amountPaise: 4000 },
  { name: 'Fixed Charges', amountPaise: 5000 },
  { name: 'Additional Charges', amountPaise: 6000 },
];

// Every other category gets one plain biller, so all of them can be tried.
for (const { id, name } of CATEGORIES) {
  if (!BILLERS.some((b) => b.category === id)) {
    BILLERS.push(biller(`mock-${id}`, name, `Test ${name}`, [input('Consumer number', { minLength: 3 })]));
  }
}

const txnRefId = () => `CC01${randomDigits(8)}${randomDigits(8)}`;

export function createMockBillpay() {
  const outcomes = new Map();
  return {
    isMock: true,
    isSandbox: true,
    channel: 'INT',
    agentId: 'CC01MOCKAGENT0000000',
    billers: async () => BILLERS,
    plans: async () => PLANS,

    fetch: async ({ biller: chosen }) => ({
      bill: {
        customerName: 'MOCK CUSTOMER',
        billNumber: 'MOCK-BILL-001',
        billDate: null,
        billPeriod: 'MONTHLY',
        dueDate: null,
        amountPaise: 184000,
        amountOptions: chosen.id === 'OTME00005XXZ43' ? OPTIONS : [],
      },
      additionalInfo: [],
      raw: {},
    }),

    validate: async ({ params }) => ({ additionalInfo: params.map(({ name, value }) => ({ name, value })), raw: {} }),

    async pay({ requestId, params }) {
      const first = params[0]?.value ?? '';
      const status = first.endsWith('8888') ? 'FAILED' : first.endsWith('9999') ? 'PENDING' : 'SUCCESS';
      const result = {
        status,
        txnRefId: txnRefId(),
        approvalRefNumber: status === 'SUCCESS' ? randomDigits(8) : null,
        reason: status === 'FAILED' ? 'Mock failure' : null,
      };
      outcomes.set(requestId, result);
      return result;
    },

    async status(requestId) {
      const known = outcomes.get(requestId);
      if (!known) return { status: 'PENDING' };
      return known.status === 'PENDING' ? { ...known, status: 'SUCCESS', approvalRefNumber: randomDigits(8) } : known;
    },

    complain: async () => ({ complaintId: `CC01${randomDigits(11)}`, assignedTo: 'Mock Biller Unit' }),
    track: async () => ({ status: 'ASSIGNED', remarks: 'Mock complaint: no one is working on it.', assignedTo: 'Mock Biller Unit' }),
  };
}
