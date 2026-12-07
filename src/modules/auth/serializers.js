import { z } from 'zod';
import { permissionKeys } from './accounts.js';

/* Explicit allow-lists: a field added to a model is not exposed until it is added here. */

export const adminProfile = z.object({
  id: z.string(),
  code: z.string().nullable(),
  email: z.string(),
  name: z.string(),
  mobile: z.string().nullable(),
  status: z.string(),
  role: z.string(),
  permissions: z.array(z.string()),
  lastLoginAt: z.string().nullable(),
});

export const partnerProfile = z.object({
  id: z.string(),
  username: z.string(),
  agencyName: z.string(),
  businessType: z.enum(['BANKING', 'TRAVEL']),
  firstName: z.string(),
  lastName: z.string(),
  email: z.string(),
  mobile: z.string(),
  state: z.string().nullable(),
  city: z.string().nullable(),
  pincode: z.string().nullable(),
  status: z.string(),
  role: z.string(),
  permissions: z.array(z.string()),
});

export const customerProfile = z.object({
  id: z.string(),
  countryCode: z.string(),
  mobile: z.string(),
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  email: z.string().nullable(),
  status: z.string(),
});

const date = (value) => value?.toISOString() ?? null;

export const serialize = {
  admin: (a) => ({
    id: a.id,
    code: a.code ?? null,
    email: a.email,
    name: a.name,
    mobile: a.mobile ?? null,
    status: a.status,
    role: a.role.name,
    permissions: permissionKeys(a),
    lastLoginAt: date(a.lastLoginAt),
  }),
  b2b: (p) => ({
    id: p.id,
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
    role: p.role.name,
    permissions: permissionKeys(p),
  }),
  b2c: (c) => ({
    id: c.id,
    countryCode: c.countryCode,
    mobile: c.mobile,
    firstName: c.firstName ?? null,
    lastName: c.lastName ?? null,
    email: c.email ?? null,
    status: c.status,
  }),
};
