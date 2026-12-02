import { randomInt } from 'node:crypto';
import mongoose from 'mongoose';
import { AppError } from '../../common/errors/app-error.js';
import { paginate } from '../../common/utils/paginate.js';
import { adminEntry } from '../audit-logs/audit.service.js';
import { Partner } from '../partners/partner.model.js';
import { Role } from '../roles/role.model.js';
import { PartnerInquiry } from './inquiry.model.js';

// No 0/O or 1/I, so a reference can be read out over the phone.
const REFERENCE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const newReference = () =>
  `INQ-${Array.from({ length: 10 }, () => REFERENCE_ALPHABET[randomInt(REFERENCE_ALPHABET.length)]).join('')}`;

const duplicate = () =>
  new AppError('DUPLICATE_RESOURCE', { message: 'An inquiry or account with these details already exists' });

/** APPROVED is absent on purpose: only partner approval can set it. */
const TRANSITIONS = { PENDING: ['UNDER_REVIEW', 'REJECTED'], UNDER_REVIEW: ['REJECTED'] };

const COPIED_FIELDS = [
  'agencyName',
  'businessType',
  'firstName',
  'lastName',
  'email',
  'mobile',
  'state',
  'city',
  'pincode',
];

export function createInquiryService({ audit, notifications }) {
  /** Creates the not-yet-approved partner for an inquiry entering review. */
  async function createPendingPartner(inquiry, actor, session) {
    const matches = await Partner.find({ $or: [{ email: inquiry.email }, { mobile: inquiry.mobile }] }).session(session);
    // A previously rejected applicant reuses their old record; anything else is a conflict.
    if (matches.length > 1 || matches.some((p) => p.status !== 'REJECTED')) throw duplicate();

    const details = Object.fromEntries(COPIED_FIELDS.map((field) => [field, inquiry[field]]));
    const changes = { ...details, status: 'PENDING_APPROVAL', inquiry: inquiry._id, assignedAdmin: actor.account._id };

    if (matches.length === 1) {
      await Partner.updateOne(
        { _id: matches[0]._id },
        {
          $set: changes,
          $unset: { passwordHash: 1, passwordResetHash: 1, passwordResetExpiresAt: 1, statusReason: 1 },
        },
        { session, runValidators: true },
      );
      return matches[0]._id;
    }
    const role = await Role.findOne({ name: 'B2B_PARTNER' }).session(session);
    const [partner] = await Partner.create(
      // The username can be replaced with a chosen one at approval.
      [{ ...changes, role: role._id, username: `tp${String(randomInt(10 ** 8)).padStart(8, '0')}` }],
      { session },
    );
    return partner._id;
  }

  return {
    async submit(input, meta) {
      const taken = await Partner.exists({
        $or: [{ email: input.email }, { mobile: input.mobile }],
        status: mongoose.trusted({ $ne: 'REJECTED' }),
      });
      if (taken) throw duplicate();
      try {
        return await PartnerInquiry.create({
          ...input,
          referenceNumber: newReference(),
          statusHistory: [{ status: 'PENDING' }],
          ip: meta.ip,
        });
      } catch (error) {
        // Do not say which of email or mobile matched.
        if (error.code === 11000) throw duplicate();
        throw error;
      }
    },

    async publicStatus({ referenceNumber, mobile }) {
      const inquiry = await PartnerInquiry.findOne({ referenceNumber, mobile });
      if (!inquiry) throw new AppError('NOT_FOUND', { message: 'No inquiry matches these details' });
      return inquiry;
    },

    list({ status, businessType, ...query }) {
      return paginate(PartnerInquiry, query, {
        filter: { ...(status ? { status } : {}), ...(businessType ? { businessType } : {}) },
        searchFields: ['agencyName', 'email', 'mobile', 'referenceNumber', 'city'],
      });
    },

    async get(id) {
      const inquiry = await PartnerInquiry.findById(id);
      if (!inquiry) throw new AppError('NOT_FOUND', { message: 'Inquiry not found' });
      return inquiry;
    },

    async changeStatus(actor, id, { status, note }, meta) {
      let rejected = null;
      await mongoose.connection.transaction(async (session) => {
        const inquiry = await PartnerInquiry.findById(id).session(session);
        if (!inquiry) throw new AppError('NOT_FOUND', { message: 'Inquiry not found' });
        if (!TRANSITIONS[inquiry.status]?.includes(status)) {
          throw new AppError('INVALID_STATUS_TRANSITION', {
            message:
              status === 'APPROVED'
                ? 'Approve the partner instead: POST /admin/partners/{partnerId}/approve'
                : `An inquiry cannot move from ${inquiry.status} to ${status}`,
          });
        }

        const previous = inquiry.status;
        const { permissions } = actor;
        if (inquiry.partner && !permissions.has('*') && !permissions.has('partners:all')) {
          const mine = await Partner.exists({ _id: inquiry.partner, assignedAdmin: actor.account._id }).session(session);
          if (!mine) throw new AppError('FORBIDDEN', { message: 'This partner is assigned to someone else' });
        }

        if (status === 'UNDER_REVIEW') inquiry.partner = await createPendingPartner(inquiry, actor, session);
        if (status === 'REJECTED') {
          inquiry.isOpen = false;
          if (inquiry.partner) {
            await Partner.updateOne({ _id: inquiry.partner }, { status: 'REJECTED', statusReason: note }, { session });
          }
        }
        inquiry.status = status;
        inquiry.statusHistory.push({ status, by: actor.account._id, note });
        await inquiry.save({ session });
        await audit.record(
          adminEntry(actor, meta, 'PARTNER_INQUIRY_STATUS_CHANGED', 'PartnerInquiry', inquiry._id, {
            from: previous,
            to: status,
          }),
          { session },
        );
        rejected = status === 'REJECTED' ? inquiry : null;
      });
      if (rejected) await notifications.rejected(rejected);
      return PartnerInquiry.findById(id);
    },
  };
}
