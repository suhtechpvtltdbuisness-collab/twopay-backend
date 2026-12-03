import mongoose from 'mongoose';

export const ORDER_TYPES = ['FLIGHT', 'BUS', 'RECHARGE', 'BILL'];
export const ORDER_STATUSES = ['PENDING_PAYMENT', 'CONFIRMED', 'CANCELLED'];

/** One booking, recharge or bill payment. All money is integer paise. */
const orderSchema = new mongoose.Schema(
  {
    reference: { type: String, required: true, unique: true },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', required: true },
    type: { type: String, enum: ORDER_TYPES, required: true },
    status: { type: String, enum: ORDER_STATUSES, default: 'PENDING_PAYMENT' },
    amountPaise: { type: Number, required: true, min: 0 },
    discountPaise: { type: Number, default: 0, min: 0 },
    offerCode: { type: String },
    // What was bought, copied from the server-held quote.
    details: { type: mongoose.Schema.Types.Mixed, required: true },
    travelAt: { type: Date },
    providerReference: { type: String },
    isMock: { type: Boolean, required: true },
    // An unpaid order cannot be confirmed after this time.
    expiresAt: { type: Date, required: true },
    cancelledAt: { type: Date },
    refund: {
      type: new mongoose.Schema(
        { amountPaise: Number, feePaise: Number, status: { type: String, enum: ['PENDING', 'PROCESSED'] } },
        { _id: false },
      ),
    },
  },
  { timestamps: true },
);

orderSchema.index({ customer: 1, createdAt: -1 });
orderSchema.index({ type: 1, status: 1, createdAt: -1 });

export const Order = mongoose.model('Order', orderSchema);
