import mongoose from 'mongoose';
import { passwordAccountFields } from '../../common/utils/account-fields.js';
import { readableCode } from '../../common/utils/sequence.js';

const adminSchema = new mongoose.Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 254 },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    // E.164. Receives the login OTP.
    mobile: { type: String, trim: true, maxlength: 16 },
    role: { type: mongoose.Schema.Types.ObjectId, ref: 'Role', required: true },
    status: { type: String, enum: ['ACTIVE', 'DISABLED'], default: 'ACTIVE' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin' },
    notificationsReadAt: { type: Date },
    ...passwordAccountFields,
  },
  { timestamps: true },
);

adminSchema.plugin(readableCode, { prefix: 'ADM' });
adminSchema.index({ status: 1, createdAt: -1 });
adminSchema.index({ passwordResetHash: 1 }, { sparse: true });

export const Admin = mongoose.model('Admin', adminSchema);
