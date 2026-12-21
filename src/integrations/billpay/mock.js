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
  ['BSES00000DEL01', 'Electricity', 'BSES Rajdhani', 'Consumer / CA number'],
  ['DJBW00000DEL01', 'Water', 'Delhi Jal Board', 'KNO / Consumer ID'],
  ['IGLG00000DEL01', 'Gas', 'Indraprastha Gas', 'BP number'],
  ['AIRB00000NAT01', 'Broadband Postpaid', 'Airtel Broadband', 'Account ID'],
  ['BSNL00000NAT01', 'Landline Postpaid', 'BSNL Landline', 'Landline number'],
  ['AIRP00000NAT01', 'Mobile Postpaid', 'Airtel Postpaid', 'Mobile number'],
  ['TATA00000NAT01', 'DTH', 'Tata Play', 'Subscriber ID'],
  ['ICIC00000NAT01', 'Fastag', 'ICICI Bank FASTag', 'Vehicle registration'],
  ['LICI00000NAT01', 'Insurance', 'LIC', 'Policy number'],
].map(([id, category, name, label]) => biller(id, category, name, [input(label, { minLength: 3 })]));

const uatInputs = ['a', 'a b', 'a b c', 'a b c d', 'a b c d e'].map((name) => input(name));

const BILLERS = [
  ...simple,
  // The two test billers Bharat Connect asks to see during front-end approval.
  biller('OTME00005XXZ43', 'Electricity', 'OTME Test Biller (Fetch and Pay)', uatInputs, { exactness: 'ANY' }),
  biller('OTNS00005XXZ43', 'Electricity', 'OTNS Test Biller (Quick Pay)', uatInputs, {
    fetch: 'NOT_SUPPORTED', adhoc: true, exactness: 'ANY',
  }),
  ...[['JIOP00000NAT01', 'Jio Prepaid'], ['AIRT00000NAT01', 'Airtel Prepaid'], ['VODA00000NAT01', 'Vi Prepaid'], ['BSNP00000NAT01', 'BSNL Prepaid']].map(
    ([id, name]) => biller(
      id, 'Mobile Prepaid', name,
      [input('Mobile Number', { type: 'NUMERIC', minLength: 10, maxLength: 10, pattern: '^[6-9][0-9]{9}$' })],
      { fetch: 'NOT_SUPPORTED', validation: 'MANDATORY', adhoc: true, hasPlans: true },
    ),
  ),
  biller('NCMC00000NAT01', 'NCMC Recharge', 'National Common Mobility Card', [input('Last 4 Digits of Card Number', { type: 'NUMERIC', minLength: 4, maxLength: 4 })], {
    fetch: 'NOT_SUPPORTED', adhoc: true, exactness: 'ANY', ccf1: { percentFee: 1, flatFeePaise: 500 },
  }),
];

// The billers of Bharat Connect's UAT test sheet ("UAT TEST DATA_INT"), by category, so every UAT case can be tried
// locally without the BillAvenue staging server. Their real names are only known to BillAvenue, so these are labelled by id.
const uat = (id, category, fields, extra = {}) =>
  biller(id, category, `${category} test biller (${id})`, fields.map((f) => (typeof f === 'string' ? input(f, { minLength: 1 }) : f)), extra);
const mobileField = input('Mobile Number', { type: 'NUMERIC', minLength: 10, maxLength: 10, pattern: '^[6-9][0-9]{9}$' });
const ONLY_VALIDATION = { fetch: 'NOT_SUPPORTED', validation: 'MANDATORY', adhoc: true };

BILLERS.push(
  uat('DUMMY0000DIG08', 'Broadband Postpaid', ['CustomerId']),
  uat('DELECTRICITY01', 'Electricity', ['CustomerId']),
  uat('MAHA00000TES01', 'Electricity', ['Consumer No', 'BU'], { exactness: 'ANY' }),
  uat('MAHA00000LAT01', 'Electricity', ['Consumer No', 'BU'], { exactness: 'ANY' }),
  uat('DUMMYFASTAG001', 'Fastag', ['Vehicle Number']),
  uat('OU12BB500NATDH', 'Fastag', ['Vehicle Registration Number']),
  uat('OU12BB000NATKB', 'Credit Card', [input('Last 4 digit of primary credit card number', { type: 'NUMERIC', minLength: 4, maxLength: 4 }), mobileField]),
  uat('BAPL00000GAS01', 'LPG Gas', ['Consumer Number', 'Distributor ID']),
  uat('DUMMY0000DIG06', 'Mobile Postpaid', [mobileField]),
  uat('DLOANREP000001', 'Loan Repayment', ['AccNum']),
  uat('DUMGI0000NAT01', 'Insurance', ['Policy Number']),
  uat('DUMSF0000NAT01', 'Subscription', ['UserId']),
  uat('ECHA00000NATDO', 'eChallan', ['Challan Number']),
  // BillAvenue names this category "E-Notice", which is not in the standard list; it is added to the categories on its own.
  uat('TEST00026NAT56', 'E-Notice', ['Vehicle Registration Number']),
  uat('PREP00000NAT8K', 'Prepaid Meter', ['Meter Number'], ONLY_VALIDATION),
  uat('DUMMY0000DIG05', 'DTH', ['Subscriber Number'], ONLY_VALIDATION),
  uat('EVRE00000NAT3X', 'EV Recharge', [mobileField], ONLY_VALIDATION),
  uat('CC51PRESINAT03', 'Mobile Prepaid', [mobileField], { ...ONLY_VALIDATION, hasPlans: true }),
  uat('STAT00001NATUM', 'NCMC Recharge', [input('Last 4 Digits of Card Number', { type: 'NUMERIC', minLength: 4, maxLength: 4 })], {
    fetch: 'NOT_SUPPORTED', adhoc: true, exactness: 'ANY', ccf1: { percentFee: 1, flatFeePaise: 500 },
  }),
);

// SAMPLE plans for testing the plan screen. They look like real operator plans but are not live
// prices: real ones come from the Bharat Connect plan service once BillAvenue is connected.
// Plan 1 is always Rs 299 and plan 2 Rs 719, so tests and demos can rely on them.
const SAMPLE = {
  'JIOP00000NAT01': [
    ['Popular', 299, '28 days · 1.5 GB/day · Unlimited calls · 100 SMS/day'],
    ['Popular', 719, '84 days · 1.5 GB/day · Unlimited calls · 100 SMS/day'],
    ['Popular', 199, '18 days · 1.5 GB/day · Unlimited calls · 100 SMS/day'],
    ['Popular', 349, '28 days · 2 GB/day · Unlimited calls · 100 SMS/day'],
    ['Unlimited 5G', 399, '28 days · 2.5 GB/day · Unlimited 5G · Unlimited calls'],
    ['Unlimited 5G', 449, '28 days · 3 GB/day · Unlimited 5G · Unlimited calls'],
    ['Unlimited 5G', 629, '56 days · 2 GB/day · Unlimited 5G · Unlimited calls'],
    ['Unlimited 5G', 859, '84 days · 2 GB/day · Unlimited 5G · Unlimited calls'],
    ['Unlimited 5G', 1199, '84 days · 3 GB/day · Unlimited 5G · Unlimited calls'],
    ['Data packs', 19, 'Add-on · 1 GB · Valid with your current plan'],
    ['Data packs', 29, 'Add-on · 2 GB · Valid with your current plan'],
    ['Data packs', 69, 'Add-on · 6 GB · Valid with your current plan'],
    ['Data packs', 139, 'Add-on · 12 GB · Valid with your current plan'],
    ['Talktime', 10, 'Top-up · Balance added as talktime'],
    ['Talktime', 50, 'Top-up · Balance added as talktime'],
    ['Talktime', 100, 'Top-up · Balance added as talktime'],
    ['Annual', 2025, '200 days · 2.5 GB/day · Unlimited 5G · Unlimited calls'],
    ['Annual', 3599, '365 days · 2.5 GB/day · Unlimited 5G · Unlimited calls'],
  ],
  'AIRT00000NAT01': [
    ['Popular', 299, '28 days · 1 GB/day · Unlimited calls · 100 SMS/day'],
    ['Popular', 719, '84 days · 1.5 GB/day · Unlimited calls · 100 SMS/day'],
    ['Popular', 199, '28 days · 2 GB total · Unlimited calls · 300 SMS'],
    ['Popular', 379, '30 days · 2 GB total · Unlimited calls · 900 SMS'],
    ['Unlimited 5G', 349, '28 days · 1.5 GB/day · Unlimited 5G · Unlimited calls'],
    ['Unlimited 5G', 409, '28 days · 2.5 GB/day · Unlimited 5G · Unlimited calls'],
    ['Unlimited 5G', 549, '56 days · 2 GB/day · Unlimited 5G · Unlimited calls'],
    ['Unlimited 5G', 859, '84 days · 2 GB/day · Unlimited 5G · Unlimited calls'],
    ['Data packs', 22, 'Add-on · 1 GB · 1 day'],
    ['Data packs', 33, 'Add-on · 2 GB · 1 day'],
    ['Data packs', 121, 'Add-on · 6 GB · 30 days'],
    ['Talktime', 10, 'Top-up · Balance added as talktime'],
    ['Talktime', 100, 'Top-up · Balance added as talktime'],
    ['Talktime', 500, 'Top-up · Balance added as talktime'],
    ['Annual', 1999, '365 days · 24 GB total · Unlimited calls · 3600 SMS'],
    ['Annual', 3599, '365 days · 2 GB/day · Unlimited 5G · Unlimited calls'],
  ],
  'VODA00000NAT01': [
    ['Popular', 299, '28 days · 1 GB/day · Unlimited calls · 100 SMS/day'],
    ['Popular', 719, '84 days · 1.5 GB/day · Unlimited calls · 100 SMS/day'],
    ['Popular', 199, '18 days · 1 GB/day · Unlimited calls · 100 SMS/day'],
    ['Popular', 349, '28 days · 1.5 GB/day · Unlimited calls · 100 SMS/day'],
    ['Unlimited', 409, '28 days · 2.5 GB/day · Unlimited calls · Weekend data rollover'],
    ['Unlimited', 579, '56 days · 1.5 GB/day · Unlimited calls · Weekend data rollover'],
    ['Unlimited', 859, '84 days · 2 GB/day · Unlimited calls · Weekend data rollover'],
    ['Data packs', 48, 'Add-on · 3 GB · 1 day'],
    ['Data packs', 98, 'Add-on · 6 GB · 7 days'],
    ['Talktime', 20, 'Top-up · Balance added as talktime'],
    ['Talktime', 100, 'Top-up · Balance added as talktime'],
    ['Annual', 3499, '365 days · 1.5 GB/day · Unlimited calls · 100 SMS/day'],
  ],
  'BSNP00000NAT01': [
    ['Popular', 299, '30 days · 3 GB/day · Unlimited calls · 100 SMS/day'],
    ['Popular', 719, '90 days · 1.5 GB/day · Unlimited calls · 100 SMS/day'],
    ['Popular', 107, '35 days · 3 GB total · Unlimited calls'],
    ['Popular', 199, '30 days · 2 GB/day · Unlimited calls · 100 SMS/day'],
    ['Validity', 147, '30 days · 10 GB total · Unlimited calls'],
    ['Validity', 397, '150 days · 2 GB/day for 30 days · Unlimited calls'],
    ['Data packs', 16, 'Add-on · 2 GB · 1 day'],
    ['Data packs', 98, 'Add-on · 22 GB · 14 days'],
    ['Talktime', 10, 'Top-up · Balance added as talktime'],
    ['Talktime', 100, 'Top-up · Balance added as talktime'],
    ['Annual', 1999, '365 days · 600 GB total · Unlimited calls · 100 SMS/day'],
  ],
};

const plansFor = (billerId) =>
  (SAMPLE[billerId] ?? SAMPLE['JIOP00000NAT01']).map(([category, rupees, description], index) => ({
    id: String(index + 1), category, name: `Rs ${rupees}`, amountPaise: rupees * 100, description,
  }));

const OPTIONS = [
  { name: 'Late Payment Fee', amountPaise: 4000 },
  { name: 'Fixed Charges', amountPaise: 5000 },
  { name: 'Additional Charges', amountPaise: 6000 },
];

// Every other category gets one plain biller, so all of them can be tried.
for (const { id, name } of CATEGORIES) {
  if (!BILLERS.some((b) => b.category === id)) {
    BILLERS.push(biller(`TEST${String(BILLERS.length).padStart(5, '0')}NAT01`, name, `${name} Biller`, [input('Consumer number', { minLength: 3 })]));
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
    plans: async (billerId) => plansFor(billerId),

    fetch: async ({ biller: chosen }) => ({
      bill: {
        customerName: 'TEST CUSTOMER',
        billNumber: 'BILL-0001',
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

    complain: async () => ({ complaintId: `CC01${randomDigits(11)}`, assignedTo: 'Biller Complaint Cell' }),
    track: async () => ({ status: 'ASSIGNED', remarks: 'Your complaint has been assigned and is being reviewed.', assignedTo: 'Biller Complaint Cell' }),
  };
}
