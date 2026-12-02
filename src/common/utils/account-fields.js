/** Fields shared by accounts that sign in with a password. */
export const passwordAccountFields = {
  passwordHash: { type: String, required: true, select: false },
  passwordResetHash: { type: String, select: false },
  passwordResetExpiresAt: { type: Date, select: false },
  lastLoginAt: { type: Date },
};
