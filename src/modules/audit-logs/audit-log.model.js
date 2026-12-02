import mongoose from 'mongoose';

const auditLogSchema = new mongoose.Schema(
  {
    actorType: { type: String, required: true, enum: ['ADMIN', 'B2B', 'B2C', 'ANONYMOUS', 'SYSTEM'] },
    actorId: { type: mongoose.Schema.Types.ObjectId },
    action: { type: String, required: true, maxlength: 64 },
    targetType: { type: String, maxlength: 40 },
    targetId: { type: mongoose.Schema.Types.ObjectId },
    metadata: { type: mongoose.Schema.Types.Mixed },
    ip: { type: String },
    userAgent: { type: String, maxlength: 255 },
    requestId: { type: String },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: 'auditlogs' },
);

auditLogSchema.index({ createdAt: -1 });
auditLogSchema.index({ actorType: 1, actorId: 1, createdAt: -1 });
auditLogSchema.index({ action: 1, createdAt: -1 });

// Append only. This blocks application code; database permissions must protect against the rest.
const refuse = () => {
  throw new Error('Audit logs are immutable');
};
for (const operation of ['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'deleteOne', 'deleteMany', 'findOneAndDelete']) {
  auditLogSchema.pre(operation, refuse);
}
auditLogSchema.pre('save', function blockResave() {
  if (!this.isNew) refuse();
});

export const AuditLog = mongoose.model('AuditLog', auditLogSchema);
