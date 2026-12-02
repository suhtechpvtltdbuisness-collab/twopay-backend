import mongoose from 'mongoose';

const sessionSchema = new mongoose.Schema(
  {
    audience: { type: String, required: true, enum: ['admin', 'b2b', 'b2c'] },
    userId: { type: mongoose.Schema.Types.ObjectId, required: true },
    // SHA-256 of the only refresh token currently valid for this session.
    tokenHash: { type: String, required: true, select: false },
    // True when the browser cookie should outlive the browser window.
    persistent: { type: Boolean, default: false },
    // Absolute end of the session. Rotation never extends it.
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
    revokedReason: {
      type: String,
      enum: ['LOGOUT', 'TOKEN_REUSE', 'PASSWORD_RESET', 'ACCOUNT_DISABLED'],
    },
    lastUsedAt: { type: Date },
    ip: { type: String },
    userAgent: { type: String, maxlength: 255 },
  },
  { timestamps: true },
);

sessionSchema.index({ audience: 1, userId: 1, revokedAt: 1 });
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const Session = mongoose.model('Session', sessionSchema);
