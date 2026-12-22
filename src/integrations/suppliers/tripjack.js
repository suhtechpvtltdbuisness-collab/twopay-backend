/*
 * TripJack flights (https://tripjack.com). Domestic one way flights: search, price check, ticketing.
 * UAT is https://apitest.tripjack.com and production is https://api.tripjack.com. The API key and
 * the caller's IP must be whitelisted by TripJack. The key never leaves the server.
 *
 * Money from TripJack is rupees with decimals. Everything here is integer paise.
 */
import { AppError } from '../../common/errors/app-error.js';

const TIMEOUT_MS = 45_000;
const paise = (rupees) => Math.round(Number(rupees) * 100);

// Domestic airports a customer can pick. TripJack has no airport list endpoint.
const AIRPORTS = [
  ['DEL', 'New Delhi'], ['BOM', 'Mumbai'], ['BLR', 'Bengaluru'], ['HYD', 'Hyderabad'], ['MAA', 'Chennai'],
  ['CCU', 'Kolkata'], ['AMD', 'Ahmedabad'], ['PNQ', 'Pune'], ['GOI', 'Goa (Dabolim)'], ['GOX', 'Goa (Mopa)'],
  ['JAI', 'Jaipur'], ['LKO', 'Lucknow'], ['COK', 'Kochi'], ['TRV', 'Thiruvananthapuram'], ['CCJ', 'Kozhikode'],
  ['GAU', 'Guwahati'], ['PAT', 'Patna'], ['BBI', 'Bhubaneswar'], ['IXC', 'Chandigarh'], ['SXR', 'Srinagar'],
  ['IXJ', 'Jammu'], ['ATQ', 'Amritsar'], ['VNS', 'Varanasi'], ['IDR', 'Indore'], ['NAG', 'Nagpur'],
  ['BHO', 'Bhopal'], ['RPR', 'Raipur'], ['IXR', 'Ranchi'], ['VTZ', 'Visakhapatnam'], ['CJB', 'Coimbatore'],
  ['IXM', 'Madurai'], ['IXE', 'Mangaluru'], ['IXB', 'Bagdogra'], ['IMF', 'Imphal'], ['IXA', 'Agartala'],
  ['DED', 'Dehradun'], ['UDR', 'Udaipur'], ['JDH', 'Jodhpur'], ['STV', 'Surat'], ['BDQ', 'Vadodara'],
  ['IXL', 'Leh'], ['IXZ', 'Port Blair'], ['TIR', 'Tirupati'], ['VGA', 'Vijayawada'], ['RAJ', 'Rajkot'],
].map(([code, city]) => ({ code, city }));

const TITLES = {
  ADULT: { MALE: 'Mr', FEMALE: 'Ms', OTHER: 'Mr' },
  CHILD: { MALE: 'Master', FEMALE: 'Miss', OTHER: 'Master' },
  INFANT: { MALE: 'Master', FEMALE: 'Miss', OTHER: 'Master' },
};

/** TripJack passenger types by age on the day of travel. */
export const passengerType = (age) => (age >= 12 ? 'ADULT' : age >= 2 ? 'CHILD' : 'INFANT');

const unavailable = (message) => new AppError('SERVICE_UNAVAILABLE', { message });

export function createTripjackFlights({ apiKey, baseUrl, fetchImpl = fetch }) {
  async function call(path, body) {
    let answer;
    try {
      answer = await fetchImpl(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { apikey: apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw unavailable('The flight supplier did not answer. Please try again.');
    }
    const json = await answer.json().catch(() => null);
    if (!json) throw unavailable('The flight supplier sent an unreadable answer.');
    const failed = json.status?.success === false || !answer.ok;
    if (failed) {
      const first = json.errors?.[0];
      const error = unavailable(first?.message ?? 'The flight supplier refused the request.');
      error.supplierCode = first?.errCode;
      error.supplierMessage = first?.message;
      throw error;
    }
    return json;
  }

  const money = (fare) => paise(fare?.fC?.TF);

  /** One whole-trip price for the searched passengers, from the cheapest fare of a trip. */
  function cheapestFare(prices, pax) {
    const wanted = Object.entries(pax).filter(([, count]) => count > 0);
    const priced = prices
      // A fare that does not price every searched passenger type cannot be booked for them.
      .filter((price) => wanted.every(([type]) => money(price.fd?.[type]) > 0))
      .map((price) => ({
        price,
        total: wanted.reduce((sum, [type, count]) => sum + money(price.fd[type]) * count, 0),
      }))
      .sort((a, b) => a.total - b.total);
    return priced[0];
  }

  function toFlight(trip, { from, to, date }, pax) {
    const chosen = cheapestFare(trip.totalPriceList, pax);
    if (!chosen) return null;
    const segments = trip.sI;
    const first = segments[0];
    const last = segments.at(-1);
    const adult = chosen.price.fd.ADULT ?? Object.values(chosen.price.fd)[0];
    const numbers = segments.map((s) => `${s.fD.aI.code} ${s.fD.fN}`);
    return {
      tripId: `${numbers.join('-')}-${from}-${to}-${date}`.replaceAll(' ', '').toLowerCase(),
      airline: first.fD.aI.name,
      flightNumber: numbers.join(', '),
      from,
      to,
      departureAt: `${first.dt}:00+05:30`,
      arrivalAt: `${last.at}:00+05:30`,
      durationMinutes: segments.reduce((sum, s) => sum + (s.duration ?? 0) + (s.cT ?? 0), 0),
      stops: segments.length - 1,
      farePaise: money(adult),
      totalPaise: chosen.total,
      baggage: `${adult.bI?.iB ?? 'No'} check-in, ${adult.bI?.cB ?? 'No'} cabin`,
      cabinClass: adult.cc,
      refundable: adult.rT === 1,
      segments: segments.map((s) => ({
        airline: s.fD.aI.name,
        flightNumber: `${s.fD.aI.code} ${s.fD.fN}`,
        from: s.da.code,
        to: s.aa.code,
        fromTerminal: s.da.terminal ?? null,
        toTerminal: s.aa.terminal ?? null,
        departureAt: `${s.dt}:00+05:30`,
        arrivalAt: `${s.at}:00+05:30`,
        durationMinutes: s.duration,
      })),
      pax,
      // Server-side only use: the fare to price-check and book. Removed before a result is shown.
      priceId: chosen.price.id,
    };
  }

  /** A fresh price for a fare, and the booking id TripJack needs to ticket it. */
  async function review(priceId) {
    const json = await call('/fms/v1/review', { priceIds: [priceId] });
    return {
      bookingId: json.bookingId,
      totalPaise: paise(json.totalPriceInfo?.totalFareDetail?.fC?.TF),
      conditions: json.conditions ?? {},
    };
  }

  return {
    isMock: false,
    airports: () => AIRPORTS,

    // Choosing a seat is not offered yet: the fare is for the passengers, not for a seat.
    flightSeats: () => [],

    async flights({ from, to, date, adults = 1, children = 0, infants = 0 }) {
      const pax = { ADULT: adults, CHILD: children, INFANT: infants };
      let json;
      try {
        json = await call('/fms/v1/air-search-all', {
          searchQuery: {
            cabinClass: 'ECONOMY',
            paxInfo: { ADULT: String(adults), CHILD: String(children), INFANT: String(infants) },
            routeInfos: [{ fromCityOrAirport: { code: from }, toCityOrAirport: { code: to }, travelDate: date }],
            searchModifiers: { isDirectFlight: false, isConnectingFlight: true },
          },
        });
      } catch (error) {
        // TripJack answers "no flights" as an error. It is an empty result, not an outage.
        if (/no\s*(result|flight)|not\s*found/i.test(error.supplierMessage ?? '')) return [];
        throw error;
      }
      const trips = json.searchResult?.tripInfos?.ONWARD ?? [];
      return trips
        .map((trip) => toFlight(trip, { from, to, date }, pax))
        .filter(Boolean)
        .sort((a, b) => a.totalPaise - b.totalPaise);
    },

    /** Price check before the money is taken, so a changed fare is found early. */
    async reviewFlight(quoted) {
      const fresh = await review(quoted.priceId);
      return { totalPaise: fresh.totalPaise, conditions: fresh.conditions };
    },

    /**
     * Tickets a paid order. Throws if TripJack refuses or if the fare went up since the customer saw it.
     * Returns the TripJack booking id and the airline PNR.
     */
    async bookFlight(order) {
      const { priceId, travellers, contact } = order.details;
      const fresh = await review(priceId);
      const quotedPaise = order.details.totalPaise;
      if (fresh.totalPaise > quotedPaise) {
        throw new AppError('SERVICE_UNAVAILABLE', { message: 'The airline changed the fare. Please search again.' });
      }
      const travellerInfos = travellers.map((t) => {
        const [firstName, ...rest] = t.name.trim().split(/\s+/);
        const type = passengerType(t.age);
        return {
          ti: TITLES[type][t.gender],
          fN: firstName,
          lN: rest.join(' ') || firstName,
          pt: type,
          ...(t.dob ? { dob: t.dob } : {}),
        };
      });
      await call('/oms/v1/air/book', {
        bookingId: fresh.bookingId,
        paymentInfos: [{ amount: fresh.totalPaise / 100 }],
        travellerInfos,
        deliveryInfo: { emails: [contact.email], contacts: [`+91${contact.mobile}`] },
      });
      const details = await call('/oms/v1/booking-details', { bookingId: fresh.bookingId, requirePaxPricing: false });
      const pnrs = (details.itemInfos?.AIR?.travellerInfos ?? []).flatMap((t) => Object.values(t.pnrDetails ?? {}));
      return {
        providerReference: fresh.bookingId,
        pnr: pnrs[0] ?? null,
        status: details.order?.status ?? null,
      };
    },
  };
}
