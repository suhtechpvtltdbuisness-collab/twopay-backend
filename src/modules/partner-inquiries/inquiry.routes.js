import { z } from 'zod';
import {
  businessType,
  email,
  indianMobile,
  personName,
  pincode,
  placeName,
} from '../../common/validators/fields.js';
import { listQuerySchema, objectId } from '../../common/validators/list-query.js';
import { defineRoute } from '../../docs/route.js';
import { requestMeta } from '../audit-logs/audit.service.js';
import { INQUIRY_STATUSES } from './inquiry.model.js';

const PUBLIC_TAG = 'Partner Inquiry';
const ADMIN_TAG = 'Admin Partner Inquiries';

const status = z.enum(INQUIRY_STATUSES);
const referenceNumber = z.string().trim().toUpperCase().regex(/^INQ-[2-9A-HJ-NP-Z]{10}$/, 'is not a valid reference');

const publicData = z.object({
  referenceNumber: z.string(),
  status,
  submittedAt: z.string(),
  updatedAt: z.string(),
});

const adminData = publicData.extend({
  id: z.string(),
  agencyName: z.string(),
  businessType: z.string(),
  firstName: z.string(),
  lastName: z.string(),
  email: z.string(),
  mobile: z.string(),
  state: z.string(),
  city: z.string(),
  pincode: z.string(),
  message: z.string().nullable(),
  partnerId: z.string().nullable(),
  history: z.array(z.object({ status, by: z.string().nullable(), note: z.string().nullable(), at: z.string() })),
});

const toPublic = (i) => ({
  referenceNumber: i.referenceNumber,
  status: i.status,
  submittedAt: i.createdAt.toISOString(),
  updatedAt: i.updatedAt.toISOString(),
});

const toAdmin = (i) => ({
  ...toPublic(i),
  id: i.id,
  agencyName: i.agencyName,
  businessType: i.businessType,
  firstName: i.firstName,
  lastName: i.lastName,
  email: i.email,
  mobile: i.mobile,
  state: i.state,
  city: i.city,
  pincode: i.pincode,
  message: i.message ?? null,
  partnerId: i.partner ? String(i.partner) : null,
  history: i.statusHistory.map((h) => ({
    status: h.status,
    by: h.by ? String(h.by) : null,
    note: h.note ?? null,
    at: h.at.toISOString(),
  })),
});

export function inquiryRoutes(container) {
  const { env, inquiries, limit } = container;
  const auth = (permission) => ({ audience: 'admin', permission });
  const params = z.strictObject({ id: objectId });

  return [
    defineRoute({
      method: 'post',
      path: '/b2b/partner-inquiries',
      tag: PUBLIC_TAG,
      summary: 'Submit a partner inquiry',
      description:
        'The "Sign Up Now" form. Creates an inquiry only, never an account. Show the returned `referenceNumber`; the applicant needs it to check status. `mobile` is 10 digits without a country code.',
      request: {
        body: z.strictObject({
          agencyName: z.string().trim().min(2).max(150),
          businessType,
          firstName: personName,
          lastName: personName,
          email,
          mobile: indianMobile,
          state: placeName,
          city: placeName,
          pincode,
          message: z.string().trim().max(200).optional(),
        }),
      },
      example: {
        agencyName: 'Example Travels',
        businessType: 'TRAVEL',
        firstName: 'Asha',
        lastName: 'Rao',
        email: 'asha@example.com',
        mobile: '9876543210',
        state: 'Karnataka',
        city: 'Bengaluru',
        pincode: '560001',
        message: 'We would like to become a partner.',
      },
      success: { status: 201, message: 'Inquiry submitted', data: publicData },
      errors: ['DUPLICATE_RESOURCE'],
      // `env` is empty when documentation is generated; the limiter is a stub then.
      middleware: [limit('inquiry-submit', 1, { max: env.INQUIRY_RATE_LIMIT_PER_HOUR, windowSeconds: 3600 })],
      handler: async ({ body, req }) => ({ data: toPublic(await inquiries.submit(body, requestMeta(req))) }),
    }),

    defineRoute({
      method: 'get',
      path: '/b2b/partner-inquiries/status',
      tag: PUBLIC_TAG,
      summary: 'Check inquiry status',
      description: 'Needs the reference number and the 10 digit mobile number used on the form.',
      request: { query: z.strictObject({ referenceNumber, mobile: indianMobile }) },
      success: { data: publicData },
      errors: ['NOT_FOUND'],
      middleware: [limit('inquiry-status')],
      handler: async ({ query }) => ({ data: toPublic(await inquiries.publicStatus(query)) }),
    }),

    defineRoute({
      method: 'get',
      path: '/admin/partner-inquiries',
      tag: ADMIN_TAG,
      summary: 'List partner inquiries',
      auth: auth('inquiries:read'),
      request: {
        query: listQuerySchema(['createdAt', 'agencyName', 'status'], {
          status: status.optional(),
          businessType: businessType.optional(),
        }),
      },
      success: { data: z.array(adminData) },
      handler: async ({ query }) => {
        const { items, meta } = await inquiries.list(query);
        return { data: items.map(toAdmin), meta };
      },
    }),

    defineRoute({
      method: 'get',
      path: '/admin/partner-inquiries/:id',
      tag: ADMIN_TAG,
      summary: 'Get a partner inquiry',
      auth: auth('inquiries:read'),
      request: { params },
      success: { data: adminData },
      errors: ['NOT_FOUND'],
      handler: async ({ params: { id } }) => ({ data: toAdmin(await inquiries.get(id)) }),
    }),

    defineRoute({
      method: 'patch',
      path: '/admin/partner-inquiries/:id/status',
      tag: ADMIN_TAG,
      summary: 'Change inquiry status',
      description:
        '`UNDER_REVIEW` creates the partner record (`PENDING_APPROVAL`, assigned to you) and returns its `partnerId`; use that id to approve or reject. `REJECTED` needs a `note`. `APPROVED` cannot be set here. The note is internal.',
      auth: auth('inquiries:manage'),
      request: {
        params,
        body: z
          .strictObject({ status, note: z.string().trim().min(3).max(500).optional() })
          .refine((v) => v.status !== 'REJECTED' || v.note, { path: ['note'], message: 'is required to reject' }),
      },
      example: { status: 'UNDER_REVIEW', note: 'Documents requested' },
      success: { message: 'Inquiry updated', data: adminData },
      errors: ['NOT_FOUND', 'INVALID_STATUS_TRANSITION', 'DUPLICATE_RESOURCE', 'FORBIDDEN'],
      handler: async ({ params: { id }, body, req }) => ({
        data: toAdmin(await inquiries.changeStatus(req.auth, id, body, requestMeta(req))),
      }),
    }),
  ];
}
