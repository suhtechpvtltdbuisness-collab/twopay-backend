import mongoose from 'mongoose';

/** One attempt to pay an order through the gateway. */
const paymentSchema = new mongoose.Schema(
  {
    // The order id we give the gateway: unique per attempt.
    gatewayOrderId: { type: String, required: true, unique: true },
    order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', required: true },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', required: true },
    amountPaise: { type: Number, required: true, min: 1 },
    // REFUND_DUE: money was taken but the order could not be completed with it.
    status: { type: String, enum: ['INITIATED', 'SUCCESS', 'FAILED', 'REFUND_DUE'], default: 'INITIATED' },
    trackingId: { type: String },
    bankRefNo: { type: String },
    paymentMode: { type: String },
    gatewayStatus: { type: String },
  },
  { timestamps: true },
);

paymentSchema.index({ order: 1 });

export const Payment = mongoose.model('Payment', paymentSchema);
