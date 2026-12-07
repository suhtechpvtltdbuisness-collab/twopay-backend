import { z } from 'zod';
import { ENTRY_STATUSES, ENTRY_TYPES } from './wallet.model.js';

export const entryData = z.object({
  id: z.string(),
  code: z.string(),
  partnerId: z.string(),
  retailerName: z.string(),
  type: z.enum(ENTRY_TYPES),
  amountPaise: z.number().int(),
  balanceAfterPaise: z.number().int(),
  reference: z.string(),
  status: z.enum(ENTRY_STATUSES),
  createdAt: z.string(),
});

export const toEntry = (e) => ({
  id: e.id,
  code: e.code,
  partnerId: String(e.partner),
  retailerName: e.retailerName,
  type: e.type,
  amountPaise: e.amountPaise,
  balanceAfterPaise: e.balanceAfterPaise,
  reference: e.reference,
  status: e.status,
  createdAt: e.createdAt.toISOString(),
});

export const summaryData = z.object({
  balancePaise: z.number().int(),
  creditPaise: z.number().int(),
  debitPaise: z.number().int(),
  series: z.array(
    z.object({
      date: z.string(),
      successful: z.number().int(),
      pending: z.number().int(),
      failed: z.number().int(),
      creditPaise: z.number().int(),
      debitPaise: z.number().int(),
      balancePaise: z.number().int(),
    }),
  ),
});

export const days = z.coerce.number().int().min(1).max(90).default(7);
