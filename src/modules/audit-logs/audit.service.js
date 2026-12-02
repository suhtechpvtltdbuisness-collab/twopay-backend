import { AuditLog } from './audit-log.model.js';

export function requestMeta(req) {
  return { ip: req.ip, userAgent: (req.get('user-agent') ?? '').slice(0, 255), requestId: String(req.id) };
}

/** Audit entry for something an administrator did. `actor` is req.auth. */
export const adminEntry = (actor, meta, action, targetType, targetId, metadata) => ({
  actorType: 'ADMIN',
  actorId: actor.account._id,
  action,
  targetType,
  targetId,
  metadata,
  ...meta,
});

export function createAuditService(logger) {
  return {
    /**
     * With a session the entry is part of the caller's transaction and failure aborts it.
     * Use that form for sensitive administrative changes.
     */
    async record(entry, { session } = {}) {
      await AuditLog.create([entry], { session });
    },

    /** For authentication events: a failed audit write is logged but does not fail the request. */
    async recordSafe(entry) {
      try {
        await AuditLog.create(entry);
      } catch (err) {
        logger.error({ err, action: entry.action }, 'Audit log write failed');
      }
    },
  };
}
