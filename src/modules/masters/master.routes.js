import mongoose from 'mongoose';
import { z } from 'zod';
import { AppError } from '../../common/errors/app-error.js';
import { paginate } from '../../common/utils/paginate.js';
import { listQuerySchema, objectId } from '../../common/validators/list-query.js';
import { defineRoute } from '../../docs/route.js';
import { adminEntry, requestMeta } from '../audit-logs/audit.service.js';
import { Employee } from '../employees/employee.model.js';
import { Banner, Department, Designation } from './master.model.js';

const TAG = 'Admin Core Master';
const name = z.string().trim().min(2).max(80);
const description = z.string().trim().max(200);
const url = z.url({ protocol: /^https$/ }).max(500);
const bannerStatus = z.enum(['ACTIVE', 'INACTIVE']);
const sortOrder = z.number().int().min(0).max(10_000);
const exampleId = '0123456789abcdef01234567';

const departmentData = z.object({ id: z.string(), code: z.string(), name: z.string(), description: z.string() });
const designationData = departmentData.extend({
  department: z.object({ id: z.string(), name: z.string() }),
});
const bannerData = z.object({
  id: z.string(),
  title: z.string(),
  imageUrl: z.string(),
  linkUrl: z.string().nullable(),
  status: bannerStatus,
  sortOrder: z.number().int(),
  createdAt: z.string(),
});

const toDepartment = (d) => ({ id: d.id, code: d.code, name: d.name, description: d.description ?? '' });
const toDesignation = (d) => ({
  ...toDepartment(d),
  department: { id: d.department.id, name: d.department.name },
});
const toBanner = (b) => ({
  id: b.id,
  title: b.title,
  imageUrl: b.imageUrl,
  linkUrl: b.linkUrl ?? null,
  status: b.status,
  sortOrder: b.sortOrder,
  createdAt: b.createdAt.toISOString(),
});

const atLeastOne = (shape) =>
  z
    .strictObject(shape)
    .partial()
    .refine((v) => Object.keys(v).length > 0, 'at least one field is required');

export function masterRoutes({ audit }) {
  const params = z.strictObject({ id: objectId });

  /** Create, change or delete together with the audit entry, atomically. */
  async function write(req, action, targetType, work) {
    let result;
    await mongoose.connection.transaction(async (session) => {
      result = await work(session);
      await audit.record(adminEntry(req.auth, requestMeta(req), action, targetType, result._id), { session });
    });
    return result;
  }

  const found = (record, label) => {
    if (!record) throw new AppError('NOT_FOUND', { message: `${label} not found` });
    return record;
  };

  async function claimDepartment(id, session) {
    found(await Department.findByIdAndUpdate(id, { $inc: { revision: 1 } }, { session }), 'Department');
  }

  const update = (model, label) => (req, id, changes) =>
    write(req, `${label.toUpperCase()}_UPDATED`, label, async (session) =>
      found(
        await model.findByIdAndUpdate(id, changes, { session, returnDocument: 'after', runValidators: true }),
        label,
      ),
    );

  const route = (method, path, permission, summary, extra) =>
    defineRoute({ method, path, tag: TAG, summary, auth: { audience: 'admin', permission }, ...extra });
  const read = (path, summary, extra) => route('get', path, 'masters:read', summary, extra);
  const manage = (method, path, summary, extra) => route(method, path, 'masters:manage', summary, extra);
  const deleted = { message: 'Deleted', data: z.object({ deleted: z.literal(true) }) };

  return [
    read('/admin/departments', 'List departments', {
      request: { query: listQuerySchema(['createdAt', 'name', 'code']) },
      success: { data: z.array(departmentData) },
      handler: async ({ query }) => {
        const { items, meta } = await paginate(Department, query, { searchFields: ['name', 'code'] });
        return { data: items.map(toDepartment), meta };
      },
    }),
    read('/admin/departments/:id', 'Get a department', {
      request: { params },
      success: { data: departmentData },
      errors: ['NOT_FOUND'],
      handler: async ({ params: { id } }) => ({
        data: toDepartment(found(await Department.findById(id), 'Department')),
      }),
    }),
    manage('post', '/admin/departments', 'Add a department', {
      request: { body: z.strictObject({ name, description: description.optional() }) },
      example: { name: 'IT Support', description: 'Technical support' },
      success: { status: 201, message: 'Department created', data: departmentData },
      errors: ['DUPLICATE_RESOURCE'],
      handler: async ({ body, req }) => ({
        data: toDepartment(
          await write(req, 'DEPARTMENT_CREATED', 'Department', (session) =>
            new Department(body).save({ session }),
          ),
        ),
      }),
    }),
    manage('patch', '/admin/departments/:id', 'Edit a department', {
      request: { params, body: atLeastOne({ name, description }) },
      example: { description: 'Technical support' },
      success: { message: 'Department updated', data: departmentData },
      errors: ['NOT_FOUND', 'DUPLICATE_RESOURCE'],
      handler: async ({ params: { id }, body, req }) => ({
        data: toDepartment(await update(Department, 'Department')(req, id, body)),
      }),
    }),
    manage('delete', '/admin/departments/:id', 'Delete a department', {
      description: 'Refused while any designation or employee uses the department.',
      request: { params },
      success: deleted,
      errors: ['NOT_FOUND', 'RESOURCE_IN_USE'],
      handler: async ({ params: { id }, req }) => {
        await write(req, 'DEPARTMENT_DELETED', 'Department', async (session) => {
          const record = found(await Department.findByIdAndDelete(id, { session }), 'Department');
          const used =
            (await Designation.exists({ department: id }).session(session)) ||
            (await Employee.exists({ department: id }).session(session));
          if (used) throw new AppError('RESOURCE_IN_USE');
          return record;
        });
        return { data: { deleted: true } };
      },
    }),

    read('/admin/designations', 'List designations', {
      request: { query: listQuerySchema(['createdAt', 'name', 'code'], { departmentId: objectId.optional() }) },
      success: { data: z.array(designationData) },
      handler: async ({ query: { departmentId, ...query } }) => {
        const { items, meta } = await paginate(Designation, query, {
          filter: departmentId ? { department: departmentId } : {},
          searchFields: ['name', 'code'],
          populate: 'department',
        });
        return { data: items.map(toDesignation), meta };
      },
    }),
    manage('post', '/admin/designations', 'Add a designation', {
      request: { body: z.strictObject({ name, departmentId: objectId, description: description.optional() }) },
      example: { name: 'Support Executive', departmentId: exampleId, description: 'Support operations' },
      success: { status: 201, message: 'Designation created', data: designationData },
      errors: ['NOT_FOUND', 'DUPLICATE_RESOURCE'],
      handler: async ({ body: { departmentId, ...body }, req }) => {
        const created = await write(req, 'DESIGNATION_CREATED', 'Designation', async (session) => {
          await claimDepartment(departmentId, session);
          return new Designation({ ...body, department: departmentId }).save({ session });
        });
        return { data: toDesignation(await created.populate('department')) };
      },
    }),
    manage('patch', '/admin/designations/:id', 'Edit a designation', {
      description: 'A designation cannot move to another department; create a new one instead.',
      request: { params, body: atLeastOne({ name, description }) },
      example: { description: 'Support operations' },
      success: { message: 'Designation updated', data: designationData },
      errors: ['NOT_FOUND', 'DUPLICATE_RESOURCE'],
      handler: async ({ params: { id }, body, req }) => {
        const record = await update(Designation, 'Designation')(req, id, body);
        return { data: toDesignation(await record.populate('department')) };
      },
    }),
    manage('delete', '/admin/designations/:id', 'Delete a designation', {
      description: 'Refused while any employee has the designation.',
      request: { params },
      success: deleted,
      errors: ['NOT_FOUND', 'RESOURCE_IN_USE'],
      handler: async ({ params: { id }, req }) => {
        await write(req, 'DESIGNATION_DELETED', 'Designation', async (session) => {
          const record = found(await Designation.findByIdAndDelete(id, { session }), 'Designation');
          if (await Employee.exists({ designation: id }).session(session)) throw new AppError('RESOURCE_IN_USE');
          return record;
        });
        return { data: { deleted: true } };
      },
    }),

    read('/admin/banners', 'List banners', {
      request: {
        query: listQuerySchema(['createdAt', 'sortOrder', 'title'], { status: bannerStatus.optional() }),
      },
      success: { data: z.array(bannerData) },
      handler: async ({ query: { status, ...query } }) => {
        const { items, meta } = await paginate(Banner, query, {
          filter: status ? { status } : {},
          searchFields: ['title'],
        });
        return { data: items.map(toBanner), meta };
      },
    }),
    manage('post', '/admin/banners', 'Add a banner', {
      description: 'Send the HTTPS address of an image that is already hosted. File upload is not available yet.',
      request: {
        body: z.strictObject({
          title: z.string().trim().min(2).max(120),
          imageUrl: url,
          linkUrl: url.optional(),
          status: bannerStatus.optional(),
          sortOrder: sortOrder.optional(),
        }),
      },
      example: { title: 'Winter offer', imageUrl: 'https://example.com/banner.png', status: 'ACTIVE' },
      success: { status: 201, message: 'Banner created', data: bannerData },
      handler: async ({ body, req }) => ({
        data: toBanner(
          await write(req, 'BANNER_CREATED', 'Banner', (session) => new Banner(body).save({ session })),
        ),
      }),
    }),
    manage('patch', '/admin/banners/:id', 'Edit a banner', {
      request: {
        params,
        body: atLeastOne({
          title: z.string().trim().min(2).max(120),
          imageUrl: url,
          linkUrl: url,
          status: bannerStatus,
          sortOrder,
        }),
      },
      example: { status: 'INACTIVE' },
      success: { message: 'Banner updated', data: bannerData },
      errors: ['NOT_FOUND'],
      handler: async ({ params: { id }, body, req }) => ({
        data: toBanner(await update(Banner, 'Banner')(req, id, body)),
      }),
    }),
    manage('delete', '/admin/banners/:id', 'Delete a banner', {
      request: { params },
      success: deleted,
      errors: ['NOT_FOUND'],
      handler: async ({ params: { id }, req }) => {
        await write(req, 'BANNER_DELETED', 'Banner', async (session) =>
          found(await Banner.findByIdAndDelete(id, { session }), 'Banner'),
        );
        return { data: { deleted: true } };
      },
    }),
  ];
}
