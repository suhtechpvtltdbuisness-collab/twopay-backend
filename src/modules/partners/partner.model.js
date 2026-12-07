import mongoose from 'mongoose';
import { passwordAccountFields } from '../../common/utils/account-fields.js';
import { readableCode } from '../../common/utils/sequence.js';

const partnerSchema = new mongoose.Schema(
  {
    username: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 32 },
    agencyName: { type: String, required: true, trim: true, maxlength: 150 },
    businessType: { type: String, required: true, enum: ['BANKING', 'TRAVEL'] },
    firstName: { type: String, required: true, trim: true, maxlength: 60 },
    lastName: { type: String, required: true, trim: true, maxlength: 60 },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 254 },
    mobile: { type: String, required: true, unique: true, maxlength: 16 },
    // Only ACTIVE partners can sign in. A partner becomes ACTIVE only through admin approval.
    status: {
      type: String,
      enum: ['PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED', 'REJECTED'],
      default: 'PENDING_APPROVAL',
    },
    role: { type: mongoose.Schema.Types.ObjectId, ref: 'Role', required: true },
    state: { type: String, trim: true, maxlength: 60 },
    city: { type: String, trim: true, maxlength: 60 },
    pincode: { type: String, match: /^[1-9]\d{5}$/ },
    inquiry: { type: mongoose.Schema.Types.ObjectId, ref: 'PartnerInquiry' },
    assignedAdmin: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
    statusReason: { type: String, maxlength: 500 },
    approvedAt: { type: Date },
    approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin' },
    ...passwordAccountFields,
    // Absent until the partner sets a password through the activation link.
    passwordHash: { type: String, select: false },
  },
  { timestamps: true },
);

partnerSchema.plugin(readableCode, { prefix: 'RTR' });
partnerSchema.index({ status: 1, createdAt: -1 });
partnerSchema.index({ assignedAdmin: 1, status: 1, createdAt: -1 });
partnerSchema.index({ passwordResetHash: 1 }, { sparse: true });

export const Partner = mongoose.model('Partner', partnerSchema);
