import mongoose from 'mongoose';
import { readableCode } from '../../common/utils/sequence.js';

const departmentSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    description: { type: String, trim: true, maxlength: 200 },
    // Bumped when something starts using the record, so a concurrent delete conflicts with it.
    revision: { type: Number, default: 0 },
  },
  { timestamps: true },
);
departmentSchema.plugin(readableCode, { prefix: 'DPT', pad: 2 });
departmentSchema.index({ name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });

const designationSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    department: { type: mongoose.Schema.Types.ObjectId, ref: 'Department', required: true },
    description: { type: String, trim: true, maxlength: 200 },
    revision: { type: Number, default: 0 },
  },
  { timestamps: true },
);
designationSchema.plugin(readableCode, { prefix: 'DSG', pad: 2 });
designationSchema.index({ department: 1, name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });

const bannerSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 120 },
    imageUrl: { type: String, required: true, maxlength: 500 },
    linkUrl: { type: String, maxlength: 500 },
    status: { type: String, enum: ['ACTIVE', 'INACTIVE'], default: 'ACTIVE' },
    sortOrder: { type: Number, default: 0 },
  },
  { timestamps: true },
);
bannerSchema.index({ status: 1, sortOrder: 1 });

export const Department = mongoose.model('Department', departmentSchema);
export const Designation = mongoose.model('Designation', designationSchema);
export const Banner = mongoose.model('Banner', bannerSchema);
