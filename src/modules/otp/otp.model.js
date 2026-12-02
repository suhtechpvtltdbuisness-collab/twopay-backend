import mongoose from 'mongoose';

const otpSchema = new mongoose.Schema(
  {
    // Random and unguessable, so nobody can act on another person's request.
    requestId: { type: String, required: true, unique: true },
    phone: { type: String, required: true },
    countryCode: { type: String, required: true },
    mobile: { type: String, required: true },
    purpose: { type: String, required: true, enum: ['B2C_LOGIN'] },
    otpHash: { type: String, required: true, select: false },
    expiresAt: { type: Date, required: true },
    attempts: { type: Number, default: 0 },
    resendCount: { type: Number, default: 0 },
    consumedAt: { type: Date, default: null },
    invalidatedAt: { type: Date, default: null },
    termsAcceptedAt: { type: Date, required: true },
    ip: { type: String },
    purgeAt: { type: Date, required: true },
  },
  { timestamps: true, collection: 'otpverifications' },
);

otpSchema.index({ phone: 1, consumedAt: 1, invalidatedAt: 1 });
otpSchema.index({ purgeAt: 1 }, { expireAfterSeconds: 0 });

export const OtpVerification = mongoose.model('OTPVerification', otpSchema);
