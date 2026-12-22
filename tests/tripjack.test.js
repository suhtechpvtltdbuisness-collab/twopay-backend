import { describe, expect, it } from '@jest/globals';
import { createTripjackFlights, passengerType } from '../src/integrations/suppliers/tripjack.js';

const fare = (tf) => ({ fC: { TF: tf }, bI: { iB: '15 Kg', cB: '7 Kg' }, cc: 'ECONOMY', rT: 1 });
const seg = {
  fD: { aI: { code: 'SG', name: 'SpiceJet' }, fN: '603' }, duration: 140,
  da: { code: 'DEL', terminal: 'T1' }, aa: { code: 'BOM', terminal: 'T1' }, dt: '2027-01-11T05:45', at: '2027-01-11T08:05',
};
const trip = (id, adult, child) => ({
  sI: [seg],
  totalPriceList: [{ id, fd: { ADULT: fare(adult), ...(child ? { CHILD: fare(child) } : {}) } }],
});

function client(handler) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, key: init.headers.apikey, body });
    const json = handler(url, body);
    return { ok: json.status?.success !== false, json: async () => json };
  };
  return { calls, supplier: createTripjackFlights({ apiKey: 'k', baseUrl: 'https://x.test', fetchImpl }) };
}

describe('TripJack flights', () => {
  it('classifies passengers by age', () => {
    expect([30, 12, 11, 2, 1, 0].map(passengerType)).toEqual(['ADULT', 'ADULT', 'CHILD', 'CHILD', 'INFANT', 'INFANT']);
  });

  it('maps a search to paise, prices every passenger and sorts by total', async () => {
    const { supplier, calls } = client(() => ({
      status: { success: true },
      searchResult: { tripInfos: { ONWARD: [trip('dear', 5000.5, 4000), trip('cheap', 4152.5, 3000)] } },
    }));
    const found = await supplier.flights({ from: 'DEL', to: 'BOM', date: '2027-01-11', adults: 2, children: 1, infants: 0 });
    expect(calls[0]).toMatchObject({ url: 'https://x.test/fms/v1/air-search-all', key: 'k' });
    expect(calls[0].body.searchQuery.paxInfo).toEqual({ ADULT: '2', CHILD: '1', INFANT: '0' });
    expect(found.map((f) => f.priceId)).toEqual(['cheap', 'dear']);
    expect(found[0]).toMatchObject({ farePaise: 415250, totalPaise: 415250 * 2 + 300000, airline: 'SpiceJet', stops: 0 });
  });

  it('treats "no flights" as an empty list but other refusals as unavailable', async () => {
    const none = client(() => ({ status: { success: false }, errors: [{ errCode: '1', message: 'No Result Found' }] }));
    expect(await none.supplier.flights({ from: 'DEL', to: 'BOM', date: '2027-01-11' })).toEqual([]);
    const denied = client(() => ({ status: { success: false }, errors: [{ errCode: '408', message: 'Access Denied' }] }));
    await expect(denied.supplier.flights({ from: 'DEL', to: 'BOM', date: '2027-01-11' })).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
  });

  it('tickets with the fresh booking id and refuses a fare that went up', async () => {
    const answer = (total) => (url) => {
      if (url.endsWith('/fms/v1/review')) {
        return { status: { success: true }, bookingId: 'TJS1', totalPriceInfo: { totalFareDetail: { fC: { TF: total } } } };
      }
      if (url.endsWith('/oms/v1/air/book')) return { status: { success: true } };
      return { status: { success: true }, order: { status: 'SUCCESS' }, itemInfos: { AIR: { travellerInfos: [{ pnrDetails: { 'DEL-BOM': 'ABC123' } }] } } };
    };
    const order = {
      details: {
        priceId: 'p1', totalPaise: 415250,
        travellers: [{ name: 'Ravi Kumar', age: 30, gender: 'MALE', dob: '1996-05-14' }],
        contact: { mobile: '9876543210', email: 'ravi@example.com' },
      },
    };
    const ok = client(answer(4152.5));
    expect(await ok.supplier.bookFlight(order)).toEqual({ providerReference: 'TJS1', pnr: 'ABC123', status: 'SUCCESS' });
    expect(ok.calls[1].body).toMatchObject({
      bookingId: 'TJS1',
      paymentInfos: [{ amount: 4152.5 }],
      travellerInfos: [{ ti: 'Mr', fN: 'Ravi', lN: 'Kumar', pt: 'ADULT', dob: '1996-05-14' }],
      deliveryInfo: { emails: ['ravi@example.com'], contacts: ['+919876543210'] },
    });

    const risen = client(answer(4300));
    await expect(risen.supplier.bookFlight(order)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(risen.calls.some((c) => c.url.endsWith('/oms/v1/air/book'))).toBe(false);
  });
});
