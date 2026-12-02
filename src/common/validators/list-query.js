import { z } from 'zod';

/**
 * Query schema shared by list endpoints: pagination, sorting, search and date range.
 * Each endpoint allow-lists its sortable fields and spreads in its own filters.
 */
export function listQuerySchema(sortFields, filters = {}) {
  return z
    .strictObject({
      page: z.coerce.number().int().min(1).max(10_000).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(20),
      sortBy: z.enum(sortFields).default(sortFields[0]),
      sortOrder: z.enum(['asc', 'desc']).default('desc'),
      search: z.string().trim().min(1).max(100).optional(),
      from: z.iso.datetime({ offset: true }).optional(),
      to: z.iso.datetime({ offset: true }).optional(),
      ...filters,
    })
    .refine((q) => !q.from || !q.to || Date.parse(q.from) <= Date.parse(q.to), {
      path: ['to'],
      message: 'must not be earlier than "from"',
    });
}

export const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'must be a valid id');
