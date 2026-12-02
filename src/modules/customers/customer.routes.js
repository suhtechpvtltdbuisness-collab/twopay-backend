import { z } from 'zod';
import { email, personName, reason } from '../../common/validators/fields.js';
import { listQuerySchema, objectId } from '../../common/validators/list-query.js';
import { defineRoute } from '../../docs/route.js';
import { requestMeta } from '../audit-logs/audit.service.js';
import { customerProfile, serialize } from '../auth/serializers.js';

const ADMIN_TAG = 'Admin Customers';
const STATUSES = ['ACTIVE', 'BLOCKED'];

const adminCustomer = customerProfile.extend({
  statusReason: z.string().nullable(),
  lastLoginAt: z.string().nullable(),
  createdAt: z.string(),
});

const toAdmin = (c) => ({
  ...serialize.b2c(c),
  statusReason: c.statusReason ?? null,
  lastLoginAt: c.lastLoginAt?.toISOString() ?? null,
  createdAt: c.createdAt.toISOString(),
});

export function customerRoutes(container) {
  const { customers } = container;
  const auth = (permission) => ({ audience: 'admin', permission });
  const params = z.strictObject({ id: objectId });

  return [
    defineRoute({
      method: 'patch',
      path: '/b2c/profile',
      tag: 'B2C Profile',
      summary: 'Update my profile',
      description:
        'Read the profile with `GET /b2c/auth/me`. The mobile number cannot be changed here. `email` is not verified.',
      auth: { audience: 'b2c' },
      request: {
        body: z
          .strictObject({ firstName: personName, lastName: personName, email })
          .partial()
          .refine((v) => Object.keys(v).length > 0, 'at least one field is required'),
      },
      example: { firstName: 'Ravi', lastName: 'Kumar', email: 'ravi@example.com' },
      success: { message: 'Profile updated', data: customerProfile },
      handler: async ({ body, req }) => ({
        data: serialize.b2c(await customers.updateProfile(req.auth.account._id, body)),
      }),
    }),

    defineRoute({
      method: 'get',
      path: '/admin/customers',
      tag: ADMIN_TAG,
      summary: 'List customers',
      auth: auth('customers:read'),
      request: { query: listQuerySchema(['createdAt', 'lastLoginAt'], { status: z.enum(STATUSES).optional() }) },
      success: { data: z.array(adminCustomer) },
      handler: async ({ query }) => {
        const { items, meta } = await customers.list(query);
        return { data: items.map(toAdmin), meta };
      },
    }),

    defineRoute({
      method: 'get',
      path: '/admin/customers/:id',
      tag: ADMIN_TAG,
      summary: 'Get a customer',
      auth: auth('customers:read'),
      request: { params },
      success: { data: adminCustomer },
      errors: ['NOT_FOUND'],
      handler: async ({ params: { id } }) => ({ data: toAdmin(await customers.get(id)) }),
    }),

    defineRoute({
      method: 'patch',
      path: '/admin/customers/:id/status',
      tag: ADMIN_TAG,
      summary: 'Block or unblock a customer',
      description: 'Blocking signs the customer out immediately and refuses further OTP sign-in.',
      auth: auth('customers:manage'),
      request: { params, body: z.strictObject({ status: z.enum(STATUSES), reason }) },
      example: { status: 'BLOCKED', reason: 'Suspected fraud' },
      success: { message: 'Customer status updated', data: adminCustomer },
      errors: ['NOT_FOUND', 'INVALID_STATUS_TRANSITION'],
      handler: async ({ params: { id }, body, req }) => ({
        data: toAdmin(await customers.setStatus(req.auth, id, body, requestMeta(req))),
      }),
    }),
  ];
}
