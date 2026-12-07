import mongoose from 'mongoose';
import { z } from 'zod';
import { AppError } from '../../common/errors/app-error.js';
import { paginate } from '../../common/utils/paginate.js';
import { email, indianMobile } from '../../common/validators/fields.js';
import { listQuerySchema, objectId } from '../../common/validators/list-query.js';
import { defineRoute } from '../../docs/route.js';
import { adminEntry, requestMeta } from '../audit-logs/audit.service.js';
import { Department, Designation } from '../masters/master.model.js';
import { Employee, EMPLOYEE_STATUSES } from './employee.model.js';

const TAG = 'Admin Employees';
const POPULATE = ['department', 'designation'];
const name = z.string().trim().min(2).max(100);
const status = z.enum(EMPLOYEE_STATUSES);
const exampleId = '0123456789abcdef01234567';

const reference = z.object({ id: z.string(), name: z.string() });
const employeeData = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  email: z.string().nullable(),
  mobile: z.string().nullable(),
  department: reference,
  designation: reference,
  status,
  createdAt: z.string(),
});

const toReference = (record) => ({ id: record.id, name: record.name });
const toEmployee = (e) => ({
  id: e.id,
  code: e.code,
  name: e.name,
  email: e.email ?? null,
  mobile: e.mobile ?? null,
  department: toReference(e.department),
  designation: toReference(e.designation),
  status: e.status,
  createdAt: e.createdAt.toISOString(),
});

const notFound = () => new AppError('NOT_FOUND', { message: 'Employee not found' });

/** Checks the pair belongs together and holds both records against deletion. */
async function claimAssignment(departmentId, designationId, session) {
  const claim = { $inc: { revision: 1 } };
  const department = await Department.findByIdAndUpdate(departmentId, claim, { session });
  if (!department) throw new AppError('NOT_FOUND', { message: 'Department not found' });
  const designation = await Designation.findOneAndUpdate({ _id: designationId, department: departmentId }, claim, {
    session,
  });
  if (!designation) {
    throw new AppError('VALIDATION_ERROR', {
      details: [{ field: 'body.designationId', message: 'is not a designation of this department' }],
    });
  }
}

export function employeeRoutes({ audit }) {
  const params = z.strictObject({ id: objectId });
  const route = (method, path, permission, summary, extra) =>
    defineRoute({ method, path, tag: TAG, summary, auth: { audience: 'admin', permission }, ...extra });
  const record = (req, action, id, metadata, session) =>
    audit.record(adminEntry(req.auth, requestMeta(req), action, 'Employee', id, metadata), { session });

  return [
    route('get', '/admin/employees', 'employees:read', 'List employees', {
      request: {
        query: listQuerySchema(['createdAt', 'name', 'code'], {
          status: status.optional(),
          departmentId: objectId.optional(),
          designationId: objectId.optional(),
        }),
      },
      success: { data: z.array(employeeData) },
      handler: async ({ query: { status: wanted, departmentId, designationId, ...query } }) => {
        const { items, meta } = await paginate(Employee, query, {
          filter: {
            ...(wanted ? { status: wanted } : {}),
            ...(departmentId ? { department: departmentId } : {}),
            ...(designationId ? { designation: designationId } : {}),
          },
          searchFields: ['name', 'code'],
          populate: POPULATE,
        });
        return { data: items.map(toEmployee), meta };
      },
    }),

    route('get', '/admin/employees/:id', 'employees:read', 'Get an employee', {
      request: { params },
      success: { data: employeeData },
      errors: ['NOT_FOUND'],
      handler: async ({ params: { id } }) => {
        const employee = await Employee.findById(id).populate(POPULATE);
        if (!employee) throw notFound();
        return { data: toEmployee(employee) };
      },
    }),

    route('post', '/admin/employees', 'employees:manage', 'Add an employee', {
      request: {
        body: z.strictObject({
          name,
          departmentId: objectId,
          designationId: objectId,
          email: email.optional(),
          mobile: indianMobile.optional(),
        }),
      },
      example: { name: 'Nisha Rao', departmentId: exampleId, designationId: exampleId },
      success: { status: 201, message: 'Employee created', data: employeeData },
      errors: ['NOT_FOUND'],
      handler: async ({ body: { departmentId, designationId, ...body }, req }) => {
        const employee = new Employee({ ...body, department: departmentId, designation: designationId });
        await mongoose.connection.transaction(async (session) => {
          await claimAssignment(departmentId, designationId, session);
          await employee.save({ session });
          await record(req, 'EMPLOYEE_CREATED', employee._id, undefined, session);
        });
        return { data: toEmployee(await employee.populate(POPULATE)) };
      },
    }),

    route('patch', '/admin/employees/:id', 'employees:manage', 'Edit an employee', {
      description: 'Changing the department usually needs a new `designationId` too.',
      request: {
        params,
        body: z
          .strictObject({ name, departmentId: objectId, designationId: objectId, email, mobile: indianMobile, status })
          .partial()
          .refine((v) => Object.keys(v).length > 0, 'at least one field is required'),
      },
      example: { status: 'INACTIVE' },
      success: { message: 'Employee updated', data: employeeData },
      errors: ['NOT_FOUND'],
      handler: async ({ params: { id }, body, req }) => {
        const { departmentId, designationId, ...changes } = body;
        await mongoose.connection.transaction(async (session) => {
          const employee = await Employee.findById(id).session(session);
          if (!employee) throw notFound();
          employee.set(changes);
          if (departmentId || designationId) {
            employee.department = departmentId ?? employee.department;
            employee.designation = designationId ?? employee.designation;
            await claimAssignment(employee.department, employee.designation, session);
          }
          await employee.save({ session });
          await record(req, 'EMPLOYEE_UPDATED', employee._id, { fields: Object.keys(body) }, session);
        });
        return { data: toEmployee(await Employee.findById(id).populate(POPULATE)) };
      },
    }),
  ];
}
