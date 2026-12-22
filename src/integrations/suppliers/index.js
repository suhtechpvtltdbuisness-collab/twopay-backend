import { AppError } from '../../common/errors/app-error.js';
import { createMockSupplier } from './mock.js';
import { createTripjackFlights } from './tripjack.js';

const FLIGHT_METHODS = ['airports', 'flights', 'flightSeats', 'reviewFlight', 'bookFlight'];
const OTHER_METHODS = ['cities', 'operators', 'plans', 'seats', 'buses'];

/**
 * Returns a function so that a missing supplier answers 503 per request instead of at boot.
 * Flights may come from TripJack while buses, recharge and bills still use the mock.
 */
export function createSupplier(env) {
  const mockAllowed = env.SUPPLIER_PROVIDER === 'mock' && (env.NODE_ENV !== 'production' || env.DEMO_MODE);
  const mock = mockAllowed ? createMockSupplier() : null;
  const flightProvider = env.FLIGHT_PROVIDER ?? (mock ? 'mock' : undefined);
  const tripjack =
    flightProvider === 'tripjack'
      ? createTripjackFlights({ apiKey: env.TRIPJACK_API_KEY, baseUrl: env.TRIPJACK_BASE_URL })
      : null;

  let supplier = mock;
  if (tripjack) {
    const unavailable = () => {
      throw new AppError('SERVICE_UNAVAILABLE');
    };
    supplier = {
      ...(mock ?? { isMock: false, ...Object.fromEntries(OTHER_METHODS.map((name) => [name, unavailable])) }),
      ...Object.fromEntries(FLIGHT_METHODS.map((name) => [name, tripjack[name]])),
    };
  }
  if (supplier) supplier.flightsMock = !tripjack;

  return () => {
    if (!supplier) throw new AppError('SERVICE_UNAVAILABLE');
    return supplier;
  };
}
