import mongoose from 'mongoose';
import { escapeRegex } from './escape-regex.js';
import { paginationMeta } from './response.js';

/**
 * Applies the shared list query (pagination, sorting, search, date range). `filter` holds the
 * endpoint's own conditions, including any access scope, and is always ANDed with the rest.
 */
export async function paginate(model, query, { filter = {}, searchFields = [], populate } = {}) {
  const { page, limit, sortBy, sortOrder, search, from, to } = query;
  const where = { ...filter };
  if (search) {
    const pattern = new RegExp(escapeRegex(search), 'i');
    where.$or = searchFields.map((field) => ({ [field]: mongoose.trusted({ $regex: pattern }) }));
  }
  if (from || to) {
    where.createdAt = mongoose.trusted({
      ...(from ? { $gte: new Date(from) } : {}),
      ...(to ? { $lte: new Date(to) } : {}),
    });
  }
  const find = model
    .find(where)
    .sort({ [sortBy]: sortOrder === 'asc' ? 1 : -1, _id: 1 })
    .skip((page - 1) * limit)
    .limit(limit);
  if (populate) find.populate(populate);
  const [items, total] = await Promise.all([find, model.countDocuments(where)]);
  return { items, meta: paginationMeta(page, limit, total) };
}
