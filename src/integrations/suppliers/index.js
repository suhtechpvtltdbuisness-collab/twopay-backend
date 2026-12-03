import { AppError } from '../../common/errors/app-error.js';
import { createMockSupplier } from './mock.js';

/** Returns a function so that a missing supplier answers 503 per request instead of at boot. */
export function createSupplier(env) {
  const supplier = env.SUPPLIER_PROVIDER === 'mock' && (env.NODE_ENV !== 'production' || env.DEMO_MODE) ? createMockSupplier() : null;
  return () => {
    if (!supplier) throw new AppError('SERVICE_UNAVAILABLE');
    return supplier;
  };
}
