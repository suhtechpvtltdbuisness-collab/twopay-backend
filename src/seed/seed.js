import { randomToken } from '../common/utils/crypto.js';
import { backfillCodes } from '../common/utils/sequence.js';
import { adminPassword, email as emailSchema, indianMobile } from '../common/validators/fields.js';
import { Admin } from '../modules/admins/admin.model.js';
import { Partner } from '../modules/partners/partner.model.js';
import { Permission } from '../modules/roles/permission.model.js';
import { PERMISSIONS, SYSTEM_ROLES } from '../modules/roles/permission-catalog.js';
import { Role } from '../modules/roles/role.model.js';
import { SupportTicket } from '../modules/support/support.model.js';
import { hashPassword } from '../security/password.js';

/** Idempotent: system roles are brought up to date, custom roles are left alone. */
export async function seedAccessControl() {
  for (const { key, ...rest } of PERMISSIONS) {
    await Permission.updateOne({ key }, { $set: rest }, { upsert: true, runValidators: true });
  }
  const ids = new Map((await Permission.find()).map((p) => [p.key, p._id]));
  for (const { name, permissions, ...rest } of SYSTEM_ROLES) {
    await Role.updateOne(
      { name },
      { $set: { ...rest, isSystem: true, permissions: permissions.map((key) => ids.get(key)) } },
      { upsert: true, runValidators: true },
    );
  }
}

/** Readable codes for records that were created before codes existed. */
export async function seedRecordCodes() {
  for (const model of [Admin, Partner, SupportTicket]) await backfillCodes(model);
}

/** Creates the first super admin. An existing account is never modified. */
export async function seedSuperAdmin({ email, password, mobile }) {
  const address = emailSchema.parse(email);
  if (await Admin.exists({ email: address })) return { created: false, email: address };

  const chosen = password || `${randomToken(18)}a1`;
  adminPassword.parse(chosen);
  const role = await Role.findOne({ name: 'SUPER_ADMIN' });
  await Admin.create({
    email: address,
    name: 'Super Admin',
    mobile: mobile ? indianMobile.parse(mobile) : undefined,
    role: role._id,
    passwordHash: await hashPassword(chosen),
  });
  return { created: true, email: address, generatedPassword: password ? undefined : chosen };
}

/** Local development only: an active partner, because partner approval arrives in Phase 3. */
export async function seedDemoPartner() {
  const username = 'demo.partner';
  if (await Partner.exists({ username })) return { created: false, username };

  const password = `${randomToken(12)}a1`;
  const role = await Role.findOne({ name: 'B2B_PARTNER' });
  await Partner.create({
    username,
    agencyName: 'Demo Agency (development)',
    businessType: 'TRAVEL',
    firstName: 'Demo',
    lastName: 'Partner',
    email: 'demo.partner@example.com',
    mobile: '+910000000000',
    status: 'ACTIVE',
    role: role._id,
    passwordHash: await hashPassword(password),
  });
  return { created: true, username, generatedPassword: password };
}
