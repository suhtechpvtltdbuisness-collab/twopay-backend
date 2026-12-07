/*
 * Management of roles and administrators. Rule that prevents privilege escalation:
 * nobody may grant, change or take over a permission they do not hold themselves.
 */
import mongoose from 'mongoose';
import { AppError } from '../../common/errors/app-error.js';
import { paginate } from '../../common/utils/paginate.js';
import { hashPassword } from '../../security/password.js';
import { Admin } from '../admins/admin.model.js';
import { adminEntry } from '../audit-logs/audit.service.js';
import { permissionKeys } from '../auth/accounts.js';
import { Permission } from './permission.model.js';
import { Role } from './role.model.js';

const ROLE_WITH_PERMISSIONS = { path: 'role', populate: { path: 'permissions' } };

const holdsAll = (actor, keys) => actor.permissions.has('*') || keys.every((key) => actor.permissions.has(key));

function assertHoldsAll(actor, keys) {
  if (!holdsAll(actor, keys)) {
    throw new AppError('FORBIDDEN', { message: 'You cannot manage permissions you do not hold' });
  }
}

export function createAccessService({ audit, sessions }) {
  async function resolvePermissions(keys, audience) {
    const unique = [...new Set(keys)];
    const found = await Permission.find({ key: mongoose.trusted({ $in: unique }), audience });
    if (found.length !== unique.length) {
      throw new AppError('VALIDATION_ERROR', {
        details: [{ field: 'body.permissions', message: `contains a permission unknown to the "${audience}" audience` }],
      });
    }
    return found;
  }

  async function adminRole(roleId) {
    const role = await Role.findOne({ _id: roleId, audience: 'admin' }).populate('permissions');
    if (!role) throw new AppError('NOT_FOUND', { message: 'Admin role not found' });
    return role;
  }

  return {
    listPermissions: () => Permission.find().sort({ audience: 1, key: 1 }),
    listRoles: () => Role.find().populate('permissions').sort({ name: 1 }),

    async createRole(actor, input, meta) {
      const permissions = await resolvePermissions(input.permissions, input.audience);
      if (input.audience === 'admin') assertHoldsAll(actor, input.permissions);
      const role = new Role({ ...input, permissions: permissions.map((p) => p._id) });
      await mongoose.connection.transaction(async (session) => {
        await role.save({ session });
        await audit.record(
          adminEntry(actor, meta, 'ROLE_CREATED', 'Role', role._id, { name: role.name, permissions: input.permissions }),
          { session },
        );
      });
      return role.populate('permissions');
    },

    async updateRole(actor, roleId, input, meta) {
      const role = await Role.findById(roleId).populate('permissions');
      if (!role) throw new AppError('NOT_FOUND', { message: 'Role not found' });
      if (role.isSystem) throw new AppError('FORBIDDEN', { message: 'System roles cannot be changed' });

      const before = role.permissions.map((p) => p.key);
      if (role.audience === 'admin') assertHoldsAll(actor, [...before, ...(input.permissions ?? [])]);
      const changes = {};
      if (input.description !== undefined) changes.description = input.description;
      if (input.permissions) {
        changes.permissions = (await resolvePermissions(input.permissions, role.audience)).map((p) => p._id);
      }
      await mongoose.connection.transaction(async (session) => {
        await Role.updateOne({ _id: role._id }, changes, { session, runValidators: true });
        await audit.record(
          adminEntry(actor, meta, 'ROLE_UPDATED', 'Role', role._id, { before, after: input.permissions ?? before }),
          { session },
        );
      });
      return Role.findById(roleId).populate('permissions');
    },

    async listAdmins({ status, roleId, ...query }) {
      return paginate(Admin, query, {
        filter: { ...(status ? { status } : {}), ...(roleId ? { role: roleId } : {}) },
        searchFields: ['email', 'name', 'code'],
        populate: ROLE_WITH_PERMISSIONS,
      });
    },

    async createAdmin(actor, { email, name, mobile, password, roleId }, meta) {
      const role = await adminRole(roleId);
      assertHoldsAll(actor, role.permissions.map((p) => p.key));
      const passwordHash = await hashPassword(password);
      const admin = new Admin({ email, name, mobile, passwordHash, role: role._id, createdBy: actor.account._id });
      await mongoose.connection.transaction(async (session) => {
        await admin.save({ session });
        await audit.record(adminEntry(actor, meta, 'ADMIN_CREATED', 'Admin', admin._id, { role: role.name }), { session });
      });
      return admin.populate(ROLE_WITH_PERMISSIONS);
    },

    async updateAdmin(actor, adminId, { name, mobile, roleId, status }, meta) {
      if (String(actor.account._id) === adminId && (roleId || status)) {
        throw new AppError('FORBIDDEN', { message: 'You cannot change your own role or status' });
      }
      const target = await Admin.findById(adminId).populate(ROLE_WITH_PERMISSIONS);
      if (!target) throw new AppError('NOT_FOUND', { message: 'Administrator not found' });
      assertHoldsAll(actor, permissionKeys(target));

      const changes = {};
      if (name !== undefined) changes.name = name;
      if (mobile !== undefined) changes.mobile = mobile;
      if (status !== undefined) changes.status = status;
      if (roleId) {
        const role = await adminRole(roleId);
        assertHoldsAll(actor, role.permissions.map((p) => p.key));
        changes.role = role._id;
      }
      await mongoose.connection.transaction(async (session) => {
        await Admin.updateOne({ _id: target._id }, changes, { session, runValidators: true });
        if (status === 'DISABLED') await sessions.revokeAll('admin', target._id, 'ACCOUNT_DISABLED', { session });
        await audit.record(
          adminEntry(actor, meta, 'ADMIN_UPDATED', 'Admin', target._id, { name, roleId, status }),
          { session },
        );
      });
      return Admin.findById(adminId).populate(ROLE_WITH_PERMISSIONS);
    },
  };
}
