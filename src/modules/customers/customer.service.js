import mongoose from 'mongoose';
import { AppError } from '../../common/errors/app-error.js';
import { paginate } from '../../common/utils/paginate.js';
import { adminEntry } from '../audit-logs/audit.service.js';
import { Customer } from './customer.model.js';

const notFound = () => new AppError('NOT_FOUND', { message: 'Customer not found' });

export function createCustomerService({ audit, sessions }) {
  async function get(id) {
    const customer = await Customer.findById(id);
    if (!customer) throw notFound();
    return customer;
  }

  return {
    get,

    list({ status, ...query }) {
      return paginate(Customer, query, {
        filter: status ? { status } : {},
        searchFields: ['phone', 'email', 'firstName', 'lastName'],
      });
    },

    updateProfile(customerId, changes) {
      return Customer.findByIdAndUpdate(customerId, changes, { returnDocument: 'after', runValidators: true });
    },

    async setStatus(actor, id, { status, reason }, meta) {
      await mongoose.connection.transaction(async (session) => {
        const customer = await Customer.findById(id).session(session);
        if (!customer) throw notFound();
        if (customer.status === status) {
          throw new AppError('INVALID_STATUS_TRANSITION', { message: `The customer is already ${status}` });
        }
        await Customer.updateOne({ _id: customer._id }, { status, statusReason: reason }, { session });
        if (status === 'BLOCKED') await sessions.revokeAll('b2c', customer._id, 'ACCOUNT_DISABLED', { session });
        const action = status === 'BLOCKED' ? 'CUSTOMER_BLOCKED' : 'CUSTOMER_UNBLOCKED';
        await audit.record(adminEntry(actor, meta, action, 'Customer', customer._id, { reason }), { session });
      });
      return get(id);
    },
  };
}
