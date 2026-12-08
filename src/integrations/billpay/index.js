import { AppError } from '../../common/errors/app-error.js';
import { createBillAvenue } from './billavenue.js';
import { createMockBillpay } from './mock.js';

/**
 * BILLPAY_PROVIDER picks the bill network. Left unset, bills follow SUPPLIER_PROVIDER.
 * Returns a function so that a missing provider answers 503 per request instead of at boot.
 */
export function createBillpay(env, dependencies) {
  const name = env.BILLPAY_PROVIDER ?? env.SUPPLIER_PROVIDER;
  let billpay = null;
  if (name === 'billavenue') billpay = createBillAvenue(env, dependencies);
  else if (name === 'mock' && (env.NODE_ENV !== 'production' || env.DEMO_MODE)) billpay = createMockBillpay();
  return () => {
    if (!billpay) throw new AppError('SERVICE_UNAVAILABLE');
    return billpay;
  };
}
