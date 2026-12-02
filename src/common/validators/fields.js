import { z } from 'zod';

const password = (min) =>
  z
    .string()
    .min(min, `must be at least ${min} characters`)
    .max(128)
    .regex(/[A-Za-z]/, 'must contain a letter')
    .regex(/\d/, 'must contain a number');

export const partnerPassword = password(10);
export const adminPassword = password(12);

/** Login accepts any length-bounded string so that password rules are not leaked or enforced twice. */
export const submittedPassword = z.string().min(1).max(128);

export const username = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9._-]{4,32}$/, 'must be 4-32 characters: letters, numbers, dot, underscore or hyphen');

export const email = z.string().trim().toLowerCase().pipe(z.email().max(254));

export const personName = z.string().trim().min(1).max(60);

/** Ten digit Indian mobile number, stored in E.164 form. */
export const indianMobile = z
  .string()
  .regex(/^[6-9]\d{9}$/, 'must be a 10 digit Indian mobile number')
  .transform((digits) => `+91${digits}`);

export const placeName = z.string().trim().min(2).max(60);

export const pincode = z.string().regex(/^[1-9]\d{5}$/, 'must be a 6 digit pincode');

export const reason = z.string().trim().min(3).max(500);

export const businessType = z.enum(['BANKING', 'TRAVEL']);
