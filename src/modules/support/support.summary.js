import { z } from 'zod';
import { SupportTicket } from './support.model.js';

export const ticketCounts = z.object({
  total: z.number().int(),
  open: z.number().int(),
  inProgress: z.number().int(),
  disputed: z.number().int(),
  answered: z.number().int(),
  closed: z.number().int(),
});

const KEYS = { OPEN: 'open', IN_PROGRESS: 'inProgress', DISPUTED: 'disputed', ANSWERED: 'answered', CLOSED: 'closed' };

export async function countTickets() {
  const rows = await SupportTicket.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]);
  const counts = { total: 0, open: 0, inProgress: 0, disputed: 0, answered: 0, closed: 0 };
  for (const { _id, count } of rows) {
    counts[KEYS[_id]] = count;
    counts.total += count;
  }
  return counts;
}
