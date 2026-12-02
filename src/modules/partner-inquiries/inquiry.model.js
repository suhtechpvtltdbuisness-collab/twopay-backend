import mongoose from 'mongoose';

export const INQUIRY_STATUSES = ['PENDING', 'UNDER_REVIEW', 'APPROVED', 'REJECTED'];

const historySchema = new mongoose.Schema(
  {
    status: { type: String, enum: INQUIRY_STATUSES, required: true },
    by: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin' },
    note: { type: String, maxlength: 500 },
    at: { type: Date, default: Date.now },
  },
  { _id: false },
);

const inquirySchema = new mongoose.Schema(
  {
    referenceNumber: { type: String, required: true, unique: true },
    agencyName: { type: String, required: true, trim: true, maxlength: 150 },
    businessType: { type: String, required: true, enum: ['BANKING', 'TRAVEL'] },
    firstName: { type: String, required: true, trim: true, maxlength: 60 },
    lastName: { type: String, required: true, trim: true, maxlength: 60 },
    email: { type: String, required: true, lowercase: true, trim: true, maxlength: 254 },
    mobile: { type: String, required: true, maxlength: 16 },
    state: { type: String, required: true, trim: true, maxlength: 60 },
    city: { type: String, required: true, trim: true, maxlength: 60 },
    pincode: { type: String, required: true, match: /^[1-9]\d{5}$/ },
    message: { type: String, trim: true, maxlength: 200 },
    status: { type: String, enum: INQUIRY_STATUSES, default: 'PENDING' },
    // False once rejected, which allows the same person to apply again.
    isOpen: { type: Boolean, default: true },
    // Created when review starts. Absent for inquiries nobody has picked up.
    partner: { type: mongoose.Schema.Types.ObjectId, ref: 'Partner' },
    statusHistory: [historySchema],
    ip: { type: String },
  },
  { timestamps: true, collection: 'partnerinquiries' },
);

inquirySchema.index({ status: 1, createdAt: -1 });
inquirySchema.index({ createdAt: -1 });
// One open inquiry per email and per mobile, enforced even for simultaneous submissions.
inquirySchema.index({ email: 1 }, { unique: true, partialFilterExpression: { isOpen: true } });
inquirySchema.index({ mobile: 1 }, { unique: true, partialFilterExpression: { isOpen: true } });

export const PartnerInquiry = mongoose.model('PartnerInquiry', inquirySchema);
