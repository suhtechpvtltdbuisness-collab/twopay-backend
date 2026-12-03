import mongoose from 'mongoose';
import { z } from 'zod';
import { AppError } from '../../common/errors/app-error.js';
import { paginate } from '../../common/utils/paginate.js';
import { listQuerySchema, objectId } from '../../common/validators/list-query.js';
import { defineRoute } from '../../docs/route.js';
import { adminEntry, requestMeta } from '../audit-logs/audit.service.js';
import { ORDER_TYPES } from '../orders/order.model.js';
import { Offer } from './offer.model.js';

const fields = {
  title: z.string().trim().min(3).max(120),
  service: z.enum(ORDER_TYPES),
  discountType: z.enum(['FLAT', 'PERCENT']),
  value: z.number().int().positive(),
  minAmountPaise: z.number().int().min(0).default(0),
  maxDiscountPaise: z.number().int().positive().optional(),
  validTill: z.iso.datetime({ offset: true }).optional(),
};
const view = z.object({
  id: z.string(),
  code: z.string(),
  title: z.string(),
  service: z.string(),
  discountType: z.string(),
  value: z.number(),
  minAmountPaise: z.number(),
  maxDiscountPaise: z.number().nullable(),
  validTill: z.string().nullable(),
  active: z.boolean(),
});
const toOffer = (o) => ({
  id: String(o._id),
  code: o.code,
  title: o.title,
  service: o.service,
  discountType: o.discountType,
  value: o.value,
  minAmountPaise: o.minAmountPaise,
  maxDiscountPaise: o.maxDiscountPaise ?? null,
  validTill: o.validTill?.toISOString() ?? null,
  active: o.active,
});

export function offerRoutes({ audit }) {
  const auth = { audience: 'admin', permission: 'offers:manage' };

  return [
    defineRoute({
      method: 'get',
      path: '/b2c/offers',
      tag: 'B2C Offers',
      summary: 'Current offers',
      request: { query: z.strictObject({ service: z.enum(ORDER_TYPES).optional() }) },
      success: { data: z.array(view) },
      handler: async ({ query }) => {
        const offers = await Offer.find({
          active: true,
          ...(query.service ? { service: query.service } : {}),
        })
          .sort({ createdAt: -1 })
          .limit(100);
        return { data: offers.filter((o) => !o.validTill || o.validTill > new Date()).map(toOffer) };
      },
    }),

    defineRoute({
      method: 'get',
      path: '/admin/offers',
      tag: 'Admin Offers',
      summary: 'List offers',
      auth,
      request: { query: listQuerySchema(['createdAt']) },
      success: { data: z.array(view) },
      handler: async ({ query }) => {
        const { items, meta } = await paginate(Offer, query, { searchFields: ['code', 'title'] });
        return { data: items.map(toOffer), meta };
      },
    }),

    defineRoute({
      method: 'post',
      path: '/admin/offers',
      tag: 'Admin Offers',
      summary: 'Create an offer',
      auth,
      request: {
        body: z
          .strictObject({ code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{3,20}$/), ...fields })
          .refine((v) => v.discountType !== 'PERCENT' || v.value <= 100, {
            path: ['value'],
            message: 'must be at most 100 for a percentage',
          }),
      },
      example: {
        code: 'FLY500',
        title: 'Save ₹500 on your first flight',
        service: 'FLIGHT',
        discountType: 'FLAT',
        value: 50000,
        minAmountPaise: 300000,
      },
      success: { status: 201, message: 'Offer created', data: view },
      errors: ['DUPLICATE_RESOURCE'],
      handler: async ({ body, req }) => {
        if (await Offer.exists({ code: body.code })) {
          throw new AppError('DUPLICATE_RESOURCE', { details: [{ field: 'code', message: 'already in use' }] });
        }
        const offer = await Offer.create(body);
        await audit.record(adminEntry(req.auth, requestMeta(req), 'OFFER_CREATED', 'Offer', offer._id, {}));
        return { data: toOffer(offer) };
      },
    }),

    defineRoute({
      method: 'patch',
      path: '/admin/offers/:id',
      tag: 'Admin Offers',
      summary: 'Enable or disable an offer',
      auth,
      request: { params: z.strictObject({ id: objectId }), body: z.strictObject({ active: z.boolean() }) },
      example: { active: true },
      success: { message: 'Offer updated', data: view },
      errors: ['NOT_FOUND'],
      handler: async ({ params: { id }, body, req }) => {
        const offer = await Offer.findOneAndUpdate(
          { _id: new mongoose.Types.ObjectId(id) },
          body,
          { returnDocument: 'after' },
        );
        if (!offer) throw new AppError('NOT_FOUND', { message: 'Offer not found' });
        await audit.record(adminEntry(req.auth, requestMeta(req), 'OFFER_UPDATED', 'Offer', offer._id, body));
        return { data: toOffer(offer) };
      },
    }),
  ];
}
