import { z } from 'zod';
import { adminPassword, email, indianMobile } from '../../common/validators/fields.js';
import { listQuerySchema, objectId } from '../../common/validators/list-query.js';
import { defineRoute } from '../../docs/route.js';
import { requestMeta } from '../audit-logs/audit.service.js';
import { adminProfile, serialize } from '../auth/serializers.js';

const TAG = 'Admin Access Control';

const permissionData = z.object({ key: z.string(), audience: z.string(), description: z.string() });
const roleData = z.object({
  id: z.string(),
  name: z.string(),
  audience: z.string(),
  description: z.string(),
  isSystem: z.boolean(),
  permissions: z.array(z.string()),
});

const toRole = (r) => ({
  id: r.id,
  name: r.name,
  audience: r.audience,
  description: r.description ?? '',
  isSystem: r.isSystem,
  permissions: r.permissions.map((p) => p.key),
});

const params = z.strictObject({ id: objectId });
const permissionList = z.array(z.string().max(64)).max(100);
const name = z.string().trim().min(2).max(100);
const exampleId = '0123456789abcdef01234567';

export function accessRoutes(container) {
  const { access } = container;
  const auth = (permission) => ({ audience: 'admin', permission });

  return [
    defineRoute({
      method: 'get',
      path: '/admin/permissions',
      tag: TAG,
      summary: 'List permissions',
      auth: auth('permissions:read'),
      success: { data: z.array(permissionData) },
      handler: async () => ({
        data: (await access.listPermissions()).map((p) => ({
          key: p.key,
          audience: p.audience,
          description: p.description ?? '',
        })),
      }),
    }),

    defineRoute({
      method: 'get',
      path: '/admin/roles',
      tag: TAG,
      summary: 'List roles',
      auth: auth('roles:read'),
      success: { data: z.array(roleData) },
      handler: async () => ({ data: (await access.listRoles()).map(toRole) }),
    }),

    defineRoute({
      method: 'post',
      path: '/admin/roles',
      tag: TAG,
      summary: 'Create a role',
      description: 'You can grant only permissions you hold yourself.',
      auth: auth('roles:manage'),
      request: {
        body: z.strictObject({
          name: z.string().regex(/^[A-Z][A-Z0-9_]{2,39}$/, 'must be UPPER_SNAKE_CASE, 3-40 characters'),
          audience: z.enum(['admin', 'b2b']),
          description: z.string().trim().max(200).optional(),
          permissions: permissionList,
        }),
      },
      example: { name: 'SUPPORT', audience: 'admin', description: 'Support team', permissions: ['admins:read'] },
      success: { status: 201, message: 'Role created', data: roleData },
      errors: ['DUPLICATE_RESOURCE'],
      handler: async ({ body, req }) => ({
        data: toRole(await access.createRole(req.auth, body, requestMeta(req))),
      }),
    }),

    defineRoute({
      method: 'patch',
      path: '/admin/roles/:id',
      tag: TAG,
      summary: 'Update a role',
      description: '`permissions` replaces the whole list. System roles cannot be changed. Takes effect immediately.',
      auth: auth('roles:manage'),
      request: {
        params,
        body: z
          .strictObject({ description: z.string().trim().max(200).optional(), permissions: permissionList.optional() })
          .refine((v) => Object.keys(v).length > 0, 'at least one field is required'),
      },
      example: { permissions: ['admins:read', 'roles:read'] },
      success: { message: 'Role updated', data: roleData },
      errors: ['NOT_FOUND'],
      handler: async ({ params: { id }, body, req }) => ({
        data: toRole(await access.updateRole(req.auth, id, body, requestMeta(req))),
      }),
    }),

    defineRoute({
      method: 'get',
      path: '/admin/admins',
      tag: TAG,
      summary: 'List administrators',
      auth: auth('admins:read'),
      request: {
        query: listQuerySchema(['createdAt', 'name', 'email'], {
          status: z.enum(['ACTIVE', 'DISABLED']).optional(),
          roleId: objectId.optional(),
        }),
      },
      success: { data: z.array(adminProfile) },
      handler: async ({ query }) => {
        const { items, meta } = await access.listAdmins(query);
        return { data: items.map(serialize.admin), meta };
      },
    }),

    defineRoute({
      method: 'post',
      path: '/admin/admins',
      tag: TAG,
      summary: 'Create an administrator',
      description:
        'Pass an admin role id from "List roles". Tell the new administrator to set their own password with "forgot password".',
      auth: auth('admins:manage'),
      request: { body: z.strictObject({ email, name, mobile: indianMobile, password: adminPassword, roleId: objectId }) },
      example: { email: 'staff@example.com', name: 'Staff Member', mobile: '9876500000', password: 'a-long-initial-passphrase-1', roleId: exampleId },
      success: { status: 201, message: 'Administrator created', data: adminProfile },
      errors: ['NOT_FOUND', 'DUPLICATE_RESOURCE'],
      handler: async ({ body, req }) => ({
        data: serialize.admin(await access.createAdmin(req.auth, body, requestMeta(req))),
      }),
    }),

    defineRoute({
      method: 'patch',
      path: '/admin/admins/:id',
      tag: TAG,
      summary: 'Update an administrator',
      description:
        'Disabling ends all of that administrator\'s sessions. You cannot change your own role or status.',
      auth: auth('admins:manage'),
      request: {
        params,
        body: z
          .strictObject({ name: name.optional(), mobile: indianMobile.optional(), roleId: objectId.optional(), status: z.enum(['ACTIVE', 'DISABLED']).optional() })
          .refine((v) => Object.keys(v).length > 0, 'at least one field is required'),
      },
      example: { status: 'DISABLED' },
      success: { message: 'Administrator updated', data: adminProfile },
      errors: ['NOT_FOUND'],
      handler: async ({ params: { id }, body, req }) => ({
        data: serialize.admin(await access.updateAdmin(req.auth, id, body, requestMeta(req))),
      }),
    }),
  ];
}
