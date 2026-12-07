/* "Membership" is not a record of its own: it lists retailers and employees side by side. */
import { z } from 'zod';
import { AppError } from '../../common/errors/app-error.js';
import { escapeRegex } from '../../common/utils/escape-regex.js';
import { paginationMeta } from '../../common/utils/response.js';
import { listQuerySchema, objectId } from '../../common/validators/list-query.js';
import { defineRoute } from '../../docs/route.js';
import { Employee } from '../employees/employee.model.js';
import { Partner } from '../partners/partner.model.js';
import { holds, scopeFor } from '../partners/partner.scope.js';

const TAG = 'Admin Membership';
const USER_TYPES = ['RETAILER', 'EMPLOYEE'];
const STATUSES = ['ACTIVE', 'INACTIVE'];

const memberData = z.object({
  id: z.string(),
  code: z.string().nullable(),
  name: z.string(),
  userName: z.string().nullable(),
  userType: z.enum(USER_TYPES),
  status: z.enum(STATUSES),
  registeredAt: z.string(),
});

const toMember = (m) => ({
  id: String(m._id),
  code: m.code ?? null,
  name: m.name,
  userName: m.userName ?? null,
  userType: m.userType,
  status: m.status,
  registeredAt: m.createdAt.toISOString(),
});

const fields = { code: 1, createdAt: 1 };

/** One pipeline over the sources this administrator may read. */
async function aggregate(actor, { userType, match = {}, stages = [] }) {
  const sources = [];
  if (holds(actor, 'partners:read') && userType !== 'EMPLOYEE') {
    sources.push({
      model: Partner,
      pipeline: [
        { $match: { ...scopeFor(actor), status: { $ne: 'REJECTED' } } },
        {
          $project: {
            ...fields,
            name: { $concat: ['$firstName', ' ', '$lastName'] },
            userName: '$username',
            userType: { $literal: 'RETAILER' },
            status: { $cond: [{ $eq: ['$status', 'ACTIVE'] }, 'ACTIVE', 'INACTIVE'] },
          },
        },
      ],
    });
  }
  if (holds(actor, 'employees:read') && userType !== 'RETAILER') {
    sources.push({
      model: Employee,
      pipeline: [{ $project: { ...fields, name: 1, status: 1, userType: { $literal: 'EMPLOYEE' } } }],
    });
  }
  if (!holds(actor, 'partners:read') && !holds(actor, 'employees:read')) throw new AppError('FORBIDDEN');
  if (userType && !sources.length) throw new AppError('FORBIDDEN');

  const [first, ...others] = sources;
  return first.model.aggregate([
    ...first.pipeline,
    ...others.map(({ model, pipeline }) => ({ $unionWith: { coll: model.collection.collectionName, pipeline } })),
    { $match: match },
    ...stages,
  ]);
}

export function memberRoutes() {
  const route = (path, summary, extra) =>
    defineRoute({ method: 'get', path, tag: TAG, summary, auth: { audience: 'admin', permission: 'members:read' }, ...extra });
  const ACCESS =
    'Retailers need `partners:read` (and follow assignment), employees need `employees:read`. You see the ones you may read.';

  return [
    route('/admin/members', 'List members', {
      description: `${ACCESS} \`search\` matches name, user name or code; \`from\`/\`to\` filter the registration date.`,
      request: {
        query: listQuerySchema(['createdAt', 'name'], {
          userType: z.enum(USER_TYPES).optional(),
          status: z.enum(STATUSES).optional(),
        }),
      },
      success: { data: z.array(memberData) },
      errors: ['FORBIDDEN'],
      handler: async ({ query, req }) => {
        const { page, limit, sortBy, sortOrder, search, from, to, userType, status } = query;
        const match = {};
        if (status) match.status = status;
        if (from || to) {
          match.createdAt = { ...(from ? { $gte: new Date(from) } : {}), ...(to ? { $lte: new Date(to) } : {}) };
        }
        if (search) {
          const pattern = new RegExp(escapeRegex(search), 'i');
          match.$or = [{ name: pattern }, { userName: pattern }, { code: pattern }];
        }
        const [result] = await aggregate(req.auth, {
          userType,
          match,
          stages: [
            {
              $facet: {
                items: [
                  { $sort: { [sortBy]: sortOrder === 'asc' ? 1 : -1, _id: 1 } },
                  { $skip: (page - 1) * limit },
                  { $limit: limit },
                ],
                total: [{ $count: 'value' }],
              },
            },
          ],
        });
        return {
          data: result.items.map(toMember),
          meta: paginationMeta(page, limit, result.total[0]?.value ?? 0),
        };
      },
    }),

    route('/admin/members/:id', 'Membership details', {
      description: ACCESS,
      request: { params: z.strictObject({ id: objectId }) },
      success: { data: memberData },
      errors: ['NOT_FOUND', 'FORBIDDEN'],
      handler: async ({ params: { id }, req }) => {
        const [member] = await aggregate(req.auth, {
          match: { $expr: { $eq: ['$_id', { $toObjectId: id }] } },
        });
        if (!member) throw new AppError('NOT_FOUND', { message: 'Member not found' });
        return { data: toMember(member) };
      },
    }),
  ];
}
