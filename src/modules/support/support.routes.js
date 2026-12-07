import { z } from 'zod';
import { AppError } from '../../common/errors/app-error.js';
import { paginate } from '../../common/utils/paginate.js';
import { email, personName } from '../../common/validators/fields.js';
import { listQuerySchema, objectId } from '../../common/validators/list-query.js';
import { defineRoute } from '../../docs/route.js';
import { adminEntry, requestMeta } from '../audit-logs/audit.service.js';
import { SupportTicket, TICKET_STATUSES } from './support.model.js';
import { countTickets, ticketCounts } from './support.summary.js';

const subject = z.string().trim().min(3).max(150);
const message = z.string().trim().min(3).max(2000);
const view = z.object({
  id: z.string(),
  number: z.string().nullable(),
  name: z.string().nullable(),
  email: z.string().nullable(),
  subject: z.string(),
  orderReference: z.string().nullable(),
  status: z.string(),
  messages: z.array(z.object({ from: z.string(), text: z.string(), at: z.string() })),
  createdAt: z.string(),
});
const toTicket = (t) => ({
  id: String(t._id),
  number: t.code ?? null,
  name: t.name ?? null,
  email: t.email ?? null,
  subject: t.subject,
  orderReference: t.orderReference ?? null,
  status: t.status,
  messages: t.messages.map((m) => ({ from: m.from, text: m.text, at: m.at.toISOString() })),
  createdAt: t.createdAt.toISOString(),
});
const found = (ticket) => {
  if (!ticket) throw new AppError('NOT_FOUND', { message: 'Ticket not found' });
  return ticket;
};
const list = async (query, filter) => {
  const { items, meta } = await paginate(SupportTicket, query, { filter, searchFields: ['code', 'subject', 'orderReference'] });
  return { data: items.map(toTicket), meta };
};

export function supportRoutes({ audit, limit }) {
  const params = z.strictObject({ id: objectId });
  const mine = (method, path, summary, extra) =>
    defineRoute({ method, path, tag: 'B2C Support', summary, auth: { audience: 'b2c' }, ...extra });
  const admin = (method, path, permission, summary, extra) =>
    defineRoute({ method, path, tag: 'Admin Support', summary, auth: { audience: 'admin', permission }, ...extra });
  const statusQuery = listQuerySchema(['createdAt'], { status: z.enum(TICKET_STATUSES).optional() });
  const byStatus = ({ status, ...query }, filter = {}) => list(query, { ...filter, ...(status ? { status } : {}) });

  return [
    defineRoute({
      method: 'post',
      path: '/b2c/contact',
      tag: 'B2C Support',
      summary: 'Contact form',
      request: { body: z.strictObject({ name: personName, email, subject, message }) },
      example: { name: 'Ravi', email: 'ravi@example.com', subject: 'Question', message: 'How do I book a bus?' },
      success: { status: 201, message: 'Message received', data: z.object({ received: z.literal(true) }) },
      middleware: [limit('contact', 1)],
      handler: async ({ body: { message: text, ...body } }) => {
        await SupportTicket.create({ ...body, messages: [{ from: 'CUSTOMER', text }] });
        return { data: { received: true } };
      },
    }),

    mine('post', '/b2c/support/tickets', 'Raise a ticket', {
      request: { body: z.strictObject({ subject, message, orderReference: z.string().max(40).optional() }) },
      example: { subject: 'Refund not received', message: 'Please check my refund.' },
      success: { status: 201, message: 'Ticket created', data: view },
      handler: async ({ body: { message: text, ...body }, req }) => ({
        data: toTicket(
          await SupportTicket.create({
            ...body,
            customer: req.auth.account._id,
            messages: [{ from: 'CUSTOMER', text }],
          }),
        ),
      }),
    }),

    mine('get', '/b2c/support/tickets', 'My tickets', {
      request: { query: statusQuery },
      success: { data: z.array(view) },
      handler: ({ query, req }) => byStatus(query, { customer: req.auth.account._id }),
    }),

    mine('get', '/b2c/support/tickets/:id', 'Ticket details', {
      request: { params },
      success: { data: view },
      errors: ['NOT_FOUND'],
      handler: async ({ params: { id }, req }) => ({
        data: toTicket(found(await SupportTicket.findOne({ _id: id, customer: req.auth.account._id }))),
      }),
    }),

    admin('get', '/admin/support/tickets', 'support:read', 'List tickets and contact messages', {
      request: { query: statusQuery },
      success: { data: z.array(view) },
      handler: ({ query }) => byStatus(query),
    }),

    // Declared before "/:id" so "summary" is not read as an id.
    admin('get', '/admin/support/tickets/summary', 'support:read', 'Ticket counts by status', {
      success: { data: ticketCounts },
      handler: async () => ({ data: await countTickets() }),
    }),

    admin('get', '/admin/support/tickets/:id', 'support:read', 'Get a ticket', {
      request: { params },
      success: { data: view },
      errors: ['NOT_FOUND'],
      handler: async ({ params: { id } }) => ({ data: toTicket(found(await SupportTicket.findById(id))) }),
    }),

    admin('patch', '/admin/support/tickets/:id/status', 'support:manage', 'Change ticket status', {
      request: { params, body: z.strictObject({ status: z.enum(TICKET_STATUSES) }) },
      example: { status: 'IN_PROGRESS' },
      success: { message: 'Ticket status updated', data: view },
      errors: ['NOT_FOUND'],
      handler: async ({ params: { id }, body: { status }, req }) => {
        const ticket = found(await SupportTicket.findByIdAndUpdate(id, { status }, { returnDocument: 'after' }));
        await audit.record(
          adminEntry(req.auth, requestMeta(req), 'TICKET_STATUS_CHANGED', 'SupportTicket', ticket._id, { status }),
        );
        return { data: toTicket(ticket) };
      },
    }),

    admin('post', '/admin/support/tickets/:id/reply', 'support:manage', 'Reply to a ticket', {
      description: 'The reply is stored on the ticket. No email is sent.',
      request: { params, body: z.strictObject({ message, status: z.enum(['ANSWERED', 'CLOSED']).default('ANSWERED') }) },
      example: { message: 'We are checking this.', status: 'ANSWERED' },
      success: { message: 'Reply saved', data: view },
      errors: ['NOT_FOUND'],
      handler: async ({ params: { id }, body, req }) => {
        const ticket = found(await SupportTicket.findById(id));
        ticket.messages.push({ from: 'ADMIN', text: body.message });
        ticket.status = body.status;
        await ticket.save();
        await audit.record(adminEntry(req.auth, requestMeta(req), 'TICKET_REPLIED', 'SupportTicket', ticket._id, {}));
        return { data: toTicket(ticket) };
      },
    }),
  ];
}
