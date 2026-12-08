import mongoose from 'mongoose';

/** The last Biller Info answer, kept because the network limits how often it may be asked. */
const catalogueSchema = new mongoose.Schema({
  _id: { type: String },
  billers: { type: mongoose.Schema.Types.Mixed, required: true },
  syncedAt: { type: Date, required: true },
});

const complaintSchema = new mongoose.Schema(
  {
    complaintId: { type: String, required: true, unique: true },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', required: true },
    order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', required: true },
    txnRefId: { type: String, required: true },
    disposition: { type: String, required: true },
    description: { type: String, required: true },
    status: { type: String, default: 'REGISTERED' },
    assignedTo: { type: String },
    remarks: { type: String },
  },
  { timestamps: true },
);

complaintSchema.index({ customer: 1, createdAt: -1 });

export const BillerCatalogue = mongoose.model('BillerCatalogue', catalogueSchema);
export const BillComplaint = mongoose.model('BillComplaint', complaintSchema);
