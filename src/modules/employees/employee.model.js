import mongoose from 'mongoose';
import { readableCode } from '../../common/utils/sequence.js';

export const EMPLOYEE_STATUSES = ['ACTIVE', 'INACTIVE'];

/** A staff record. Employees do not sign in; console access is given by creating an administrator. */
const employeeSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    email: { type: String, lowercase: true, trim: true, maxlength: 254 },
    mobile: { type: String, maxlength: 16 },
    department: { type: mongoose.Schema.Types.ObjectId, ref: 'Department', required: true },
    designation: { type: mongoose.Schema.Types.ObjectId, ref: 'Designation', required: true },
    status: { type: String, enum: EMPLOYEE_STATUSES, default: 'ACTIVE' },
  },
  { timestamps: true },
);
employeeSchema.plugin(readableCode, { prefix: 'EMP' });
employeeSchema.index({ status: 1, createdAt: -1 });
employeeSchema.index({ department: 1, createdAt: -1 });
employeeSchema.index({ designation: 1 });

export const Employee = mongoose.model('Employee', employeeSchema);
