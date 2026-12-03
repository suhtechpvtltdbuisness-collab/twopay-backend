import mongoose from 'mongoose';

const offerSchema = new mongoose.Schema(
  {
    code: { type: String, required: true, unique: true, uppercase: true, maxlength: 20 },
    title: { type: String, required: true, maxlength: 120 },
    service: { type: String, enum: ['FLIGHT', 'BUS', 'RECHARGE', 'BILL'], required: true },
    discountType: { type: String, enum: ['FLAT', 'PERCENT'], required: true },
    // Paise for FLAT, whole percent for PERCENT.
    value: { type: Number, required: true, min: 1 },
    minAmountPaise: { type: Number, default: 0, min: 0 },
    maxDiscountPaise: { type: Number, min: 1 },
    validTill: { type: Date },
    active: { type: Boolean, default: true },
  },
  { timestamps: true },
);

export const Offer = mongoose.model('Offer', offerSchema);
