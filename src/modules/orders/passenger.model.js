import mongoose from 'mongoose';

const passengerSchema = new mongoose.Schema(
  {
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', required: true },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    age: { type: Number, required: true, min: 0, max: 120 },
    gender: { type: String, enum: ['MALE', 'FEMALE', 'OTHER'], required: true },
  },
  { timestamps: true },
);

passengerSchema.index({ customer: 1, createdAt: -1 });

export const Passenger = mongoose.model('SavedPassenger', passengerSchema);
