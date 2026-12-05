/*
 * MOCK flight, bus, recharge and bill supplier. Every value is invented and nothing is booked
 * or paid anywhere. Replace with real vendor adapters of the same shape.
 */
const AIRPORTS = [
  ['DEL', 'New Delhi'], ['BOM', 'Mumbai'], ['BLR', 'Bengaluru'], ['GOI', 'Goa'],
  ['JAI', 'Jaipur'], ['HYD', 'Hyderabad'], ['MAA', 'Chennai'], ['CCU', 'Kolkata'],
].map(([code, city]) => ({ code, city }));

const CITIES = ['Delhi', 'Jaipur', 'Mumbai', 'Pune', 'Bengaluru', 'Hyderabad', 'Manali', 'Chandigarh'];

const OPERATORS = ['Airtel', 'Jio', 'Vi', 'BSNL'].map((name) => ({ id: name.toLowerCase(), name }));

const PLANS = [
  { id: 'p199', amountPaise: 19900, validity: '28 days', description: '1.5 GB/day, unlimited calls' },
  { id: 'p299', amountPaise: 29900, validity: '28 days', description: '2 GB/day, unlimited calls' },
  { id: 'p719', amountPaise: 71900, validity: '84 days', description: '1.5 GB/day, unlimited calls' },
];

const BILLERS = [
  ['electricity', 'BSES Rajdhani', 'Consumer / CA number'],
  ['water', 'Delhi Jal Board', 'KNO / Consumer ID'],
  ['gas', 'Indraprastha Gas', 'BP number'],
  ['broadband', 'Airtel Broadband', 'Account ID'],
  ['landline', 'BSNL Landline', 'Landline number'],
  ['postpaid', 'Airtel Postpaid', 'Mobile number'],
  ['dth', 'Tata Play', 'Subscriber ID'],
  ['fastag', 'ICICI Bank FASTag', 'Vehicle registration'],
  ['insurance', 'LIC', 'Policy number'],
].map(([category, name, idLabel]) => ({ id: `mock-${category}`, category, name, idLabel }));

const SEATS = Array.from({ length: 24 }, (_, i) => `L${i + 1}`);

// Rows 1 to 5, six abreast. The first row costs extra.
const FLIGHT_SEATS = [1, 2, 3, 4, 5].flatMap((row) => [...'ABCDEF'].map((letter) => ({ row, number: `${row}${letter}` })));
const FRONT_ROW_EXTRA_PAISE = 50000;

const time = (date, hour) => `${date}T${String(hour).padStart(2, '0')}:00:00+05:30`;

export function createMockSupplier() {
  return {
    isMock: true,
    airports: () => AIRPORTS,
    cities: () => CITIES,
    operators: () => OPERATORS,
    plans: () => PLANS,
    billers: () => BILLERS,
    seats: () => SEATS.map((number, i) => ({ number, farePaise: i < 6 ? 99900 : 89900 })),

    /** `farePaise` is the whole price for the traveller in that seat. */
    flightSeats: (farePaise) =>
      FLIGHT_SEATS.map(({ row, number }) => ({
        number,
        farePaise: farePaise + (row === 1 ? FRONT_ROW_EXTRA_PAISE : 0),
      })),

    flights({ from, to, date }) {
      return [['IndiGo', '6E 2031', 6, 489900], ['Air India', 'AI 865', 11, 562000], ['Akasa Air', 'QP 1120', 18, 451000]].map(
        ([airline, flightNumber, hour, farePaise]) => ({
          // Stable for the same flight on the same day, so seat holds collide across searches.
          tripId: `${flightNumber}-${from}-${to}-${date}`.replaceAll(' ', '').toLowerCase(),
          airline, flightNumber, from, to, departureAt: time(date, hour), arrivalAt: time(date, hour + 2), farePaise,
          baggage: '15 kg check-in, 7 kg cabin', refundable: true,
        }),
      );
    },

    buses({ from, to, date }) {
      return [['zing', 'Zingbus', 7], ['intr', 'IntrCity SmartBus', 21]].map(([key, operator, hour]) => ({
        // Stable for the same bus on the same day, so seat holds collide across searches.
        tripId: `${key}-${from}-${to}-${date}`.toLowerCase(),
        operator, from, to, departureAt: time(date, hour), arrivalAt: time(date, hour + 2), farePaise: 89900,
        boardingPoints: [`${from} Central ISBT`, `${from} Bypass`],
        droppingPoints: [`${to} Main Bus Stand`, `${to} Circle`],
      }));
    },

    bill: () => ({ customerName: 'MOCK CUSTOMER', billNumber: 'MOCK-BILL-001', amountPaise: 184000, dueDate: null }),
  };
}
