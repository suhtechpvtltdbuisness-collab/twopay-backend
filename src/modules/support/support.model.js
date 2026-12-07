import mongoose from 'mongoose';
import { readableCode } from '../../common/utils/sequence.js';

export const TICKET_STATUSES = ['OPEN', 'IN_PROGRESS', 'DISPUTED', 'ANSWERED', 'CLOSED'];

const ticketSchema = new mongoose.Schema(
  {
    // Absent for a message sent through the public contact form.
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer' },
    name: { type: String, maxlength: 80 },
    email: { type: String, lowercase: true, maxlength: 254 },
    subject: { type: String, required: true, maxlength: 150 },
    orderReference: { type: String, maxlength: 40 },
    status: { type: String, enum: TICKET_STATUSES, default: 'OPEN' },
    messages: [
      new mongoose.Schema(
        {
          from: { type: String, enum: ['CUSTOMER', 'ADMIN'], required: true },
          text: { type: String, required: true, maxlength: 2000 },
          at: { type: Date, default: Date.now },
        },
        { _id: false },
      ),
    ],
  },
  { timestamps: true },
);

ticketSchema.plugin(readableCode, { prefix: 'TK' });
ticketSchema.index({ customer: 1, createdAt: -1 });
ticketSchema.index({ status: 1, createdAt: -1 });

export const SupportTicket = mongoose.model('SupportTicket', ticketSchema);
