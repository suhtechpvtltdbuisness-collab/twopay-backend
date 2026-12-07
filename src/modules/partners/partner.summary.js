import mongoose from 'mongoose';
import { z } from 'zod';
import { Partner } from './partner.model.js';
import { scopeFor } from './partner.scope.js';

const NEW_DAYS = 30;

export const retailerCounts = z.object({
  total: z.number().int(),
  active: z.number().int(),
  inactive: z.number().int(),
  pendingApproval: z.number().int(),
  newLast30Days: z.number().int(),
});

/** Rejected applicants are not retailers, so they are not counted. */
export async function countRetailers(actor) {
  const count = (filter) => Partner.countDocuments({ ...filter, ...scopeFor(actor) });
  const notRejected = mongoose.trusted({ $ne: 'REJECTED' });
  const since = new Date(Date.now() - NEW_DAYS * 86_400_000);
  const [total, active, pendingApproval, newLast30Days] = await Promise.all([
    count({ status: notRejected }),
    count({ status: 'ACTIVE' }),
    count({ status: 'PENDING_APPROVAL' }),
    count({ status: notRejected, createdAt: mongoose.trusted({ $gte: since }) }),
  ]);
  return { total, active, inactive: total - active, pendingApproval, newLast30Days };
}
