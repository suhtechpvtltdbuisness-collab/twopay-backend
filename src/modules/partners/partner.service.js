import { randomInt } from 'node:crypto';
import mongoose from 'mongoose';
import { AppError } from '../../common/errors/app-error.js';
import { paginate } from '../../common/utils/paginate.js';
import { Admin } from '../admins/admin.model.js';
import { adminEntry } from '../audit-logs/audit.service.js';
import { PartnerInquiry } from '../partner-inquiries/inquiry.model.js';
import { Role } from '../roles/role.model.js';
import { Partner } from './partner.model.js';
import { holds, scopeFor } from './partner.scope.js';

const notFound = () => new AppError('NOT_FOUND', { message: 'Partner not found' });

const wrongStatus = (current) =>
  new AppError('INVALID_STATUS_TRANSITION', { message: `Not allowed while the partner is ${current}` });

export function createPartnerService({ audit, sessions, notifications }) {
  /** Out-of-scope partners are reported as missing, so their existence is not revealed. */
  async function find(actor, id, { session } = {}) {
    const partner = await Partner.findOne({ _id: id, ...scopeFor(actor) }).session(session ?? null);
    if (!partner) throw notFound();
    return partner;
  }

  /** One conditional update plus its audit entry, atomically. */
  async function transition(actor, id, { from, changes, action, metadata, meta, andThen }) {
    await mongoose.connection.transaction(async (session) => {
      const partner = await find(actor, id, { session });
      if (partner.status !== from) throw wrongStatus(partner.status);
      await Partner.updateOne({ _id: partner._id, status: from }, changes, { session, runValidators: true });
      await andThen?.(partner, session);
      await audit.record(adminEntry(actor, meta, action, 'Partner', partner._id, metadata), { session });
    });
    return Partner.findById(id);
  }

  /** Keeps the originating inquiry in step with the decision about its partner. */
  const closeInquiry = (actor, status, note) => async (partner, session) => {
    if (!partner.inquiry) return;
    await PartnerInquiry.updateOne(
      { _id: partner.inquiry },
      {
        $set: { status, isOpen: status !== 'REJECTED' },
        $push: { statusHistory: { status, by: actor.account._id, note, at: new Date() } },
      },
      { session },
    );
  };

  return {
    list(actor, { status, businessType, assignedAdmin, ...query }) {
      return paginate(Partner, query, {
        filter: {
          ...(status ? { status } : {}),
          ...(businessType ? { businessType } : {}),
          ...(assignedAdmin ? { assignedAdmin } : {}),
          // Last, so a query filter can never widen the scope.
          ...scopeFor(actor),
        },
        searchFields: ['agencyName', 'username', 'email', 'mobile', 'city', 'code'],
      });
    },

    get: (actor, id) => find(actor, id),

    /** Added by an administrator, but still waits for approval like any applicant. */
    async create(actor, input, meta) {
      const role = await Role.findOne({ name: 'B2B_PARTNER' });
      const partner = new Partner({
        ...input,
        role: role._id,
        assignedAdmin: actor.account._id,
        username: `tp${String(randomInt(10 ** 8)).padStart(8, '0')}`,
      });
      await mongoose.connection.transaction(async (session) => {
        await partner.save({ session });
        await audit.record(adminEntry(actor, meta, 'PARTNER_CREATED', 'Partner', partner._id), { session });
      });
      return partner;
    },

    async approve(actor, id, { username }, meta) {
      const partner = await transition(actor, id, {
        from: 'PENDING_APPROVAL',
        changes: {
          status: 'ACTIVE',
          approvedAt: new Date(),
          approvedBy: actor.account._id,
          ...(username ? { username } : {}),
        },
        action: 'PARTNER_APPROVED',
        meta,
        andThen: closeInquiry(actor, 'APPROVED'),
      });
      return { partner, activationEmailSent: await notifications.activation(partner) };
    },

    async reject(actor, id, { reason }, meta) {
      const partner = await transition(actor, id, {
        from: 'PENDING_APPROVAL',
        changes: { status: 'REJECTED', statusReason: reason },
        action: 'PARTNER_REJECTED',
        metadata: { reason },
        meta,
        andThen: closeInquiry(actor, 'REJECTED', reason),
      });
      await notifications.rejected(partner);
      return partner;
    },

    /** Suspend or reinstate an approved partner. Never a way to approve one. */
    setStatus(actor, id, { status, reason }, meta) {
      const suspending = status === 'SUSPENDED';
      return transition(actor, id, {
        from: suspending ? 'ACTIVE' : 'SUSPENDED',
        changes: { status, statusReason: reason },
        action: suspending ? 'PARTNER_SUSPENDED' : 'PARTNER_REINSTATED',
        metadata: { reason },
        meta,
        andThen: suspending
          ? (partner, session) => sessions.revokeAll('b2b', partner._id, 'ACCOUNT_DISABLED', { session })
          : undefined,
      });
    },

    async resendActivation(actor, id, meta) {
      const partner = await find(actor, id);
      if (partner.status !== 'ACTIVE') throw wrongStatus(partner.status);
      const activationEmailSent = await notifications.activation(partner);
      await audit.record(adminEntry(actor, meta, 'PARTNER_ACTIVATION_LINK_SENT', 'Partner', partner._id));
      return { activationEmailSent };
    },

    async update(actor, id, changes, meta) {
      let oldEmail = null;
      await mongoose.connection.transaction(async (session) => {
        const partner = await find(actor, id, { session });
        const emailChanged = changes.email !== undefined && changes.email !== partner.email;
        // Whoever controls the email can reset the password, so this needs the higher permission.
        if (emailChanged && !holds(actor, 'partners:approve')) {
          throw new AppError('FORBIDDEN', { message: 'Changing a partner email requires approval permission' });
        }
        await Partner.updateOne(
          { _id: partner._id },
          {
            $set: changes,
            // A link already sent to the old address must stop working.
            ...(emailChanged ? { $unset: { passwordResetHash: 1, passwordResetExpiresAt: 1 } } : {}),
          },
          { session, runValidators: true },
        );
        if (emailChanged) await sessions.revokeAll('b2b', partner._id, 'ACCOUNT_DISABLED', { session });
        await audit.record(
          adminEntry(actor, meta, 'PARTNER_UPDATED', 'Partner', partner._id, { fields: Object.keys(changes) }),
          { session },
        );
        oldEmail = emailChanged ? partner.email : null;
      });
      if (oldEmail) await notifications.emailChanged(oldEmail);
      return Partner.findById(id);
    },

    async assign(actor, id, { adminId }, meta) {
      await mongoose.connection.transaction(async (session) => {
        const partner = await find(actor, id, { session });
        if (adminId && !(await Admin.exists({ _id: adminId, status: 'ACTIVE' }).session(session))) {
          throw new AppError('NOT_FOUND', { message: 'Active administrator not found' });
        }
        await Partner.updateOne({ _id: partner._id }, { assignedAdmin: adminId }, { session });
        await audit.record(
          adminEntry(actor, meta, 'PARTNER_ASSIGNED', 'Partner', partner._id, { adminId }),
          { session },
        );
      });
      return Partner.findById(id);
    },
  };
}
