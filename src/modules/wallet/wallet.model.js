import mongoose from 'mongoose';
import { readableCode } from '../../common/utils/sequence.js';

export const ENTRY_TYPES = ['CREDIT', 'DEBIT'];
// Entries are internal and settle at once. PENDING and FAILED are for a future payment gateway.
export const ENTRY_STATUSES = ['SUCCESSFUL', 'PENDING', 'FAILED'];

const walletSchema = new mongoose.Schema(
  {
    partner: { type: mongoose.Schema.Types.ObjectId, ref: 'Partner', required: true, unique: true },
    balancePaise: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true },
);

const entrySchema = new mongoose.Schema(
  {
    partner: { type: mongoose.Schema.Types.ObjectId, ref: 'Partner', required: true },
    // Copied at the time of the entry, so history reads the same after a rename.
    retailerName: { type: String, required: true },
    type: { type: String, enum: ENTRY_TYPES, required: true },
    amountPaise: { type: Number, required: true, min: 1 },
    balanceAfterPaise: { type: Number, required: true, min: 0 },
    reference: { type: String, required: true, maxlength: 60 },
    status: { type: String, enum: ENTRY_STATUSES, default: 'SUCCESSFUL' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', required: true },
    idempotencyKey: { type: String, required: true, unique: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
entrySchema.plugin(readableCode, { prefix: 'TP', pad: 5 });
entrySchema.index({ partner: 1, createdAt: -1 });
entrySchema.index({ type: 1, createdAt: -1 });
entrySchema.index({ createdAt: -1 });

// The ledger is append only: a mistake is corrected with an opposite entry.
const refuse = () => {
  throw new Error('Wallet entries are immutable');
};
for (const operation of ['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'deleteOne', 'deleteMany', 'findOneAndDelete']) {
  entrySchema.pre(operation, refuse);
}
entrySchema.pre('save', function blockResave() {
  if (!this.isNew) refuse();
});

export const Wallet = mongoose.model('Wallet', walletSchema);
export const WalletEntry = mongoose.model('WalletEntry', entrySchema);
