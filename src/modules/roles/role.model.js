import mongoose from 'mongoose';

const roleSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, unique: true, match: /^[A-Z][A-Z0-9_]{2,39}$/ },
    audience: { type: String, required: true, enum: ['admin', 'b2b'] },
    description: { type: String, maxlength: 200 },
    permissions: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Permission' }],
    isSystem: { type: Boolean, default: false },
  },
  { timestamps: true },
);

export const Role = mongoose.model('Role', roleSchema);
