import { z } from 'zod';
import {
  businessType,
  email,
  indianMobile,
  personName,
  pincode,
  placeName,
  reason,
  username,
} from '../../common/validators/fields.js';
import { listQuerySchema, objectId } from '../../common/validators/list-query.js';
import { defineRoute } from '../../docs/route.js';
import { requestMeta } from '../audit-logs/audit.service.js';
import { countRetailers, retailerCounts } from './partner.summary.js';

const TAG = 'Admin Partners';
const STATUSES = ['PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED', 'REJECTED'];

const partnerData = z.object({
  id: z.string(),
  code: z.string().nullable(),
  username: z.string(),
  agencyName: z.string(),
  businessType: z.string(),
  firstName: z.string(),
  lastName: z.string(),
  email: z.string(),
  mobile: z.string(),
  state: z.string().nullable(),
  city: z.string().nullable(),
  pincode: z.string().nullable(),
  status: z.enum(STATUSES),
  statusReason: z.string().nullable(),
  inquiryId: z.string().nullable(),
  assignedAdminId: z.string().nullable(),
  approvedAt: z.string().nullable(),
  lastLoginAt: z.string().nullable(),
  createdAt: z.string(),
});

const optionalId = (value) => (value ? String(value) : null);

const toPartner = (p) => ({
  id: p.id,
  code: p.code ?? null,
  username: p.username,
  agencyName: p.agencyName,
  businessType: p.businessType,
  firstName: p.firstName,
  lastName: p.lastName,
  email: p.email,
  mobile: p.mobile,
  state: p.state ?? null,
  city: p.city ?? null,
  pincode: p.pincode ?? null,
  status: p.status,
  statusReason: p.statusReason ?? null,
  inquiryId: optionalId(p.inquiry),
  assignedAdminId: optionalId(p.assignedAdmin),
  approvedAt: p.approvedAt?.toISOString() ?? null,
  lastLoginAt: p.lastLoginAt?.toISOString() ?? null,
  createdAt: p.createdAt.toISOString(),
});

const SCOPE_NOTE = 'Without `partners:all` only partners assigned to you are visible; others answer 404.';

export function partnerRoutes(container) {
  const { partners } = container;
  const auth = (permission) => ({ audience: 'admin', permission });
  const params = z.strictObject({ id: objectId });
  const errors = ['NOT_FOUND', 'INVALID_STATUS_TRANSITION'];

  return [
    defineRoute({
      method: 'get',
      path: '/admin/partners',
      tag: TAG,
      summary: 'List partners',
      description: SCOPE_NOTE,
      auth: auth('partners:read'),
      request: {
        query: listQuerySchema(['createdAt', 'agencyName', 'username', 'status'], {
          status: z.enum(STATUSES).optional(),
          businessType: businessType.optional(),
          assignedAdmin: objectId.optional(),
        }),
      },
      success: { data: z.array(partnerData) },
      handler: async ({ query, req }) => {
        const { items, meta } = await partners.list(req.auth, query);
        return { data: items.map(toPartner), meta };
      },
    }),

    // Declared before "/:id" so "summary" is not read as an id.
    defineRoute({
      method: 'get',
      path: '/admin/partners/summary',
      tag: TAG,
      summary: 'Retailer counts',
      description: SCOPE_NOTE,
      auth: auth('partners:read'),
      success: { data: retailerCounts },
      handler: async ({ req }) => ({ data: await countRetailers(req.auth) }),
    }),

    defineRoute({
      method: 'post',
      path: '/admin/partners',
      tag: TAG,
      summary: 'Add a retailer',
      description:
        'The retailer is created as `PENDING_APPROVAL` and assigned to you. Approve it to send the activation email.',
      auth: auth('partners:manage'),
      request: {
        body: z.strictObject({
          agencyName: z.string().trim().min(2).max(150),
          businessType,
          firstName: personName,
          lastName: personName,
          email,
          mobile: indianMobile,
          state: placeName.optional(),
          city: placeName.optional(),
          pincode: pincode.optional(),
        }),
      },
      example: {
        agencyName: 'Lotus Retail',
        businessType: 'TRAVEL',
        firstName: 'Aarav',
        lastName: 'Shah',
        email: 'lotus@example.com',
        mobile: '9876512345',
      },
      success: { status: 201, message: 'Retailer added', data: partnerData },
      errors: ['DUPLICATE_RESOURCE'],
      handler: async ({ body, req }) => ({
        data: toPartner(await partners.create(req.auth, body, requestMeta(req))),
      }),
    }),

    defineRoute({
      method: 'get',
      path: '/admin/partners/:id',
      tag: TAG,
      summary: 'Get a partner',
      description: SCOPE_NOTE,
      auth: auth('partners:read'),
      request: { params },
      success: { data: partnerData },
      errors: ['NOT_FOUND'],
      handler: async ({ params: { id }, req }) => ({ data: toPartner(await partners.get(req.auth, id)) }),
    }),

    defineRoute({
      method: 'patch',
      path: '/admin/partners/:id',
      tag: TAG,
      summary: 'Update partner details',
      description:
        'Changing `email` also needs `partners:approve`; it signs the partner out, cancels pending links and notifies the old address.',
      auth: auth('partners:manage'),
      request: {
        params,
        body: z
          .strictObject({
            agencyName: z.string().trim().min(2).max(150),
            businessType,
            firstName: personName,
            lastName: personName,
            email,
            mobile: indianMobile,
            state: placeName,
            city: placeName,
            pincode,
          })
          .partial()
          .refine((v) => Object.keys(v).length > 0, 'at least one field is required'),
      },
      example: { city: 'Mysuru', pincode: '570001' },
      success: { message: 'Partner updated', data: partnerData },
      errors: ['NOT_FOUND', 'DUPLICATE_RESOURCE'],
      handler: async ({ params: { id }, body, req }) => ({
        data: toPartner(await partners.update(req.auth, id, body, requestMeta(req))),
      }),
    }),

    defineRoute({
      method: 'post',
      path: '/admin/partners/:id/approve',
      tag: TAG,
      summary: 'Approve a partner',
      description:
        'Only for `PENDING_APPROVAL`. Emails a single-use link where the partner sets a password. If `activationEmailSent` is false, use "Send activation link" later. Send `{}` to keep the generated username.',
      auth: auth('partners:approve'),
      request: { params, body: z.strictObject({ username: username.optional() }) },
      example: { username: 'example.travels' },
      success: { message: 'Partner approved', data: partnerData.extend({ activationEmailSent: z.boolean() }) },
      errors: [...errors, 'DUPLICATE_RESOURCE'],
      handler: async ({ params: { id }, body, req }) => {
        const { partner, activationEmailSent } = await partners.approve(req.auth, id, body, requestMeta(req));
        return { data: { ...toPartner(partner), activationEmailSent } };
      },
    }),

    defineRoute({
      method: 'post',
      path: '/admin/partners/:id/reject',
      tag: TAG,
      summary: 'Reject a partner',
      description: 'Only for `PENDING_APPROVAL`. The reason is internal; the applicant gets a general email.',
      auth: auth('partners:approve'),
      request: { params, body: z.strictObject({ reason }) },
      example: { reason: 'Documents could not be verified' },
      success: { message: 'Partner rejected', data: partnerData },
      errors,
      handler: async ({ params: { id }, body, req }) => ({
        data: toPartner(await partners.reject(req.auth, id, body, requestMeta(req))),
      }),
    }),

    defineRoute({
      method: 'patch',
      path: '/admin/partners/:id/status',
      tag: TAG,
      summary: 'Suspend or reinstate a partner',
      description: 'Only for approved partners. Suspending signs the partner out immediately.',
      auth: auth('partners:manage'),
      request: { params, body: z.strictObject({ status: z.enum(['ACTIVE', 'SUSPENDED']), reason }) },
      example: { status: 'SUSPENDED', reason: 'Compliance review' },
      success: { message: 'Partner status updated', data: partnerData },
      errors,
      handler: async ({ params: { id }, body, req }) => ({
        data: toPartner(await partners.setStatus(req.auth, id, body, requestMeta(req))),
      }),
    }),

    defineRoute({
      method: 'post',
      path: '/admin/partners/:id/activation-link',
      tag: TAG,
      summary: 'Send activation link',
      description: 'Emails a new set-password link to an active partner. The link is never returned to the admin.',
      auth: auth('partners:approve'),
      request: { params },
      success: { data: z.object({ activationEmailSent: z.boolean() }) },
      errors,
      handler: async ({ params: { id }, req }) => ({
        data: await partners.resendActivation(req.auth, id, requestMeta(req)),
      }),
    }),

    defineRoute({
      method: 'patch',
      path: '/admin/partners/:id/assignment',
      tag: TAG,
      summary: 'Assign a partner to an administrator',
      description: 'Send `adminId: null` to unassign.',
      auth: auth('partners:assign'),
      request: { params, body: z.strictObject({ adminId: objectId.nullable() }) },
      example: { adminId: '0123456789abcdef01234567' },
      success: { message: 'Partner assigned', data: partnerData },
      errors: ['NOT_FOUND'],
      handler: async ({ params: { id }, body, req }) => ({
        data: toPartner(await partners.assign(req.auth, id, body, requestMeta(req))),
      }),
    }),
  ];
}
