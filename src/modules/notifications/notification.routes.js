/* The inbox is a view over the audit log, so there is no second record of events to keep in step. */
import mongoose from 'mongoose';
import { z } from 'zod';
import { paginationMeta } from '../../common/utils/response.js';
import { defineRoute } from '../../docs/route.js';
import { Admin } from '../admins/admin.model.js';
import { AuditLog } from '../audit-logs/audit-log.model.js';
import { holds, scopedPartnerIds } from '../partners/partner.scope.js';

const TAG = 'Admin Notifications';

const KINDS = {
  PARTNER_CREATED: { permission: 'partners:read', title: 'New retailer added' },
  PARTNER_APPROVED: { permission: 'partners:read', title: 'Retailer approved' },
  WALLET_CREDITED: { permission: 'wallet:read', title: 'Wallet credit recorded' },
  WALLET_DEBITED: { permission: 'wallet:read', title: 'Wallet debit recorded' },
  TICKET_REPLIED: { permission: 'support:read', title: 'Support ticket reply' },
  TICKET_STATUS_CHANGED: { permission: 'support:read', title: 'Support ticket update' },
  // Only your own sign-ins.
  AUTH_LOGIN: { title: 'Signed in', own: true },
};

const notificationData = z.object({
  id: z.string(),
  action: z.string(),
  title: z.string(),
  targetType: z.string().nullable(),
  targetId: z.string().nullable(),
  transaction: z.string().nullable(),
  amountPaise: z.number().int().nullable(),
  read: z.boolean(),
  createdAt: z.string(),
});

async function visibleTo(actor) {
  const partnerIds = await scopedPartnerIds(actor);
  const branches = [];
  for (const [action, { permission, own }] of Object.entries(KINDS)) {
    if (own) branches.push({ action, actorType: 'ADMIN', actorId: actor.account._id });
    else if (!holds(actor, permission)) continue;
    else if (partnerIds && permission !== 'support:read') {
      branches.push({ action, targetType: 'Partner', targetId: mongoose.trusted({ $in: partnerIds }) });
    } else branches.push({ action });
  }
  return { $or: branches };
}

export function notificationRoutes() {
  const route = (method, path, summary, extra) =>
    defineRoute({ method, path, tag: TAG, summary, auth: { audience: 'admin', permission: 'notifications:read' }, ...extra });
  const newerThan = (date) => (date ? { createdAt: mongoose.trusted({ $gt: date }) } : {});

  return [
    route('get', '/admin/notifications', 'List notifications', {
      description: '`unread=true` gives the Unread tab. `meta.unread` is the badge count.',
      request: {
        query: z.strictObject({
          page: z.coerce.number().int().min(1).max(10_000).default(1),
          limit: z.coerce.number().int().min(1).max(100).default(20),
          unread: z.enum(['true', 'false']).optional(),
        }),
      },
      success: { data: z.array(notificationData) },
      handler: async ({ query: { page, limit, unread }, req }) => {
        const readAt = req.auth.account.notificationsReadAt;
        const visible = await visibleTo(req.auth);
        const unreadFilter = { ...visible, ...newerThan(readAt) };
        const filter = unread === 'true' ? unreadFilter : visible;
        const [items, total, unreadCount] = await Promise.all([
          AuditLog.find(filter)
            .sort({ createdAt: -1, _id: -1 })
            .skip((page - 1) * limit)
            .limit(limit),
          AuditLog.countDocuments(filter),
          AuditLog.countDocuments(unreadFilter),
        ]);
        return {
          data: items.map((entry) => ({
            id: entry.id,
            action: entry.action,
            title: KINDS[entry.action].title,
            targetType: entry.targetType ?? null,
            targetId: entry.targetId ? String(entry.targetId) : null,
            transaction: entry.metadata?.transaction ?? null,
            amountPaise: entry.metadata?.amountPaise ?? null,
            read: Boolean(readAt && entry.createdAt <= readAt),
            createdAt: entry.createdAt.toISOString(),
          })),
          meta: { ...paginationMeta(page, limit, total), unread: unreadCount },
        };
      },
    }),

    route('post', '/admin/notifications/read-all', 'Mark all notifications read', {
      success: { data: z.object({ readAt: z.string() }) },
      handler: async ({ req }) => {
        const readAt = new Date();
        await Admin.updateOne({ _id: req.auth.account._id }, { notificationsReadAt: readAt });
        return { data: { readAt: readAt.toISOString() } };
      },
    }),
  ];
}
