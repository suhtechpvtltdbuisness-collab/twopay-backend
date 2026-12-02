import mongoose from 'mongoose';

const customerSchema = new mongoose.Schema(
  {
    // E.164 form, e.g. +919876543210. The identity of a customer.
    phone: { type: String, required: true, unique: true, match: /^\+\d{8,15}$/ },
    countryCode: { type: String, required: true },
    mobile: { type: String, required: true },
    firstName: { type: String, trim: true, maxlength: 60 },
    lastName: { type: String, trim: true, maxlength: 60 },
    email: { type: String, lowercase: true, trim: true, maxlength: 254 },
    status: { type: String, enum: ['ACTIVE', 'BLOCKED'], default: 'ACTIVE' },
    termsAcceptedAt: { type: Date, required: true },
    lastLoginAt: { type: Date },
    statusReason: { type: String, maxlength: 500 },
  },
  { timestamps: true },
);

customerSchema.index({ status: 1, createdAt: -1 });

export const Customer = mongoose.model('Customer', customerSchema);
