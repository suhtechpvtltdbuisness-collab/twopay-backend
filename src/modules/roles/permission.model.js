import mongoose from 'mongoose';

const permissionSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, trim: true, maxlength: 64 },
    audience: { type: String, required: true, enum: ['admin', 'b2b'] },
    description: { type: String, maxlength: 200 },
  },
  { timestamps: true },
);

export const Permission = mongoose.model('Permission', permissionSchema);
