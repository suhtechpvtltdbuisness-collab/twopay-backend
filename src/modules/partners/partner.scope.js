import { Partner } from './partner.model.js';

export const holds = (actor, key) => actor.permissions.has('*') || actor.permissions.has(key);

/** Without "partners:all" an administrator reaches only the partners assigned to them. */
export const scopeFor = (actor) => (holds(actor, 'partners:all') ? {} : { assignedAdmin: actor.account._id });

/** Ids of the visible partners, or null when every partner is visible. */
export async function scopedPartnerIds(actor) {
  if (holds(actor, 'partners:all')) return null;
  return (await Partner.find(scopeFor(actor)).select('_id')).map((p) => p._id);
}
