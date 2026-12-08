import mongoose from 'mongoose';

export const ORDER_TYPES = ['FLIGHT', 'BUS', 'RECHARGE', 'BILL'];

// A mobile recharge paid through Bharat Connect is a BILL order that customers still see as a recharge.
export const RECHARGE_CATEGORY = 'mobile-prepaid';
export const offerServiceFor = (type, category) => (category === RECHARGE_CATEGORY ? 'RECHARGE' : type);
export const ORDER_STATUSES = ['PENDING_PAYMENT', 'PROCESSING', 'CONFIRMED', 'FAILED', 'CANCELLED'];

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
