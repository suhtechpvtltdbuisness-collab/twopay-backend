import mongoose from 'mongoose';
import { AppError } from '../../common/errors/app-error.js';
import { Admin } from '../admins/admin.model.js';
import { Customer } from '../customers/customer.model.js';
import { Partner } from '../partners/partner.model.js';

/** One entry per application. Each audience reads only its own collection. */
export const ACCOUNT_TYPES = {
  admin: { model: Admin, hasRole: true },
  b2b: { model: Partner, hasRole: true },
  b2c: { model: Customer, hasRole: false },
};

export async function loadActiveAccount(audience, userId) {
  const { model, hasRole } = ACCOUNT_TYPES[audience];
  if (!mongoose.isValidObjectId(userId)) throw new AppError('INVALID_TOKEN');
  const query = model.findById(userId);
  if (hasRole) query.populate({ path: 'role', populate: { path: 'permissions' } });
  const account = await query;
  if (!account) throw new AppError('SESSION_REVOKED');
  if (account.status !== 'ACTIVE') throw new AppError('ACCOUNT_DISABLED');
  return account;
}

export const permissionKeys = (account) => (account.role?.permissions ?? []).map((p) => p.key);
