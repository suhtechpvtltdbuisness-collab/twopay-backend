import { AuditLog } from '../../src/modules/audit-logs/audit-log.model.js';
import { Admin } from '../../src/modules/admins/admin.model.js';
import { Role } from '../../src/modules/roles/role.model.js';
import { seedAccessControl, seedSuperAdmin } from '../../src/seed/seed.js';
import {
  ADMIN_PASSWORD,
  adminLogin,
  bearer,
  buildTestApp,
  connectTestDependencies,
  createAdmin,
  disconnectTestDependencies,
  resetDatabase,
} from '../helpers/test-app.js';

beforeAll(connectTestDependencies);
afterAll(disconnectTestDependencies);

let ctx;
let root;
let rootAdmin;
beforeEach(async () => {
  await resetDatabase();
  ctx = buildTestApp();
  rootAdmin = await createAdmin();
  root = bearer(await adminLogin(ctx).expect(200));
});

const get = (path, auth) => ctx.api().get(`/api/v1/admin${path}`).set(auth);
const post = (path, auth, body) => ctx.api().post(`/api/v1/admin${path}`).set(auth).send(body);
const patch = (path, auth, body) => ctx.api().patch(`/api/v1/admin${path}`).set(auth).send(body);
const roleId = async (name) => (await Role.findOne({ name })).id;
const loginAs = async (email) => bearer(await adminLogin(ctx, email).expect(200));
const newAdmin = async (email, role) => ({
  email,
  name: 'New Person',
  mobile: '9876500000',
  password: ADMIN_PASSWORD,
  roleId: await roleId(role),
});

/** A role that can manage roles and admins but holds nothing else. */
async function createManager() {
  await post('/roles', root, {
    name: 'MANAGER',
    audience: 'admin',
    permissions: ['roles:read', 'roles:manage', 'admins:read', 'admins:manage'],
  }).expect(201);
  const admin = await createAdmin({ email: 'manager@example.com', role: 'MANAGER' });
  return { admin, auth: await loginAs('manager@example.com') };
}

describe('permission checks', () => {
  it('lets a read-only admin read but not change', async () => {
    await createAdmin({ email: 'reader@example.com', role: 'ADMIN' });
    const reader = await loginAs('reader@example.com');
    await get('/roles', reader).expect(200);
    await get('/permissions', reader).expect(200);
    await get('/admins', reader).expect(200);
    const res = await post('/admins', reader, await newAdmin('x@example.com', 'ADMIN')).expect(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
    await post('/roles', reader, { name: 'NEW_ROLE', audience: 'admin', permissions: [] }).expect(403);
  });

  it('applies role changes to existing sessions immediately', async () => {
    const created = await post('/roles', root, { name: 'VIEWER', audience: 'admin', permissions: [] }).expect(201);
    await createAdmin({ email: 'viewer@example.com', role: 'VIEWER' });
    const viewer = await loginAs('viewer@example.com');
    await get('/roles', viewer).expect(403);
    await patch(`/roles/${created.body.data.id}`, root, { permissions: ['roles:read'] }).expect(200);
    await get('/roles', viewer).expect(200);
  });
});

describe('administrator management', () => {
  it('creates an administrator, audits it and never returns the password', async () => {
    const res = await post('/admins', root, await newAdmin('staff@example.com', 'ADMIN')).expect(201);
    expect(res.body.data).toMatchObject({ email: 'staff@example.com', role: 'ADMIN' });
    expect(JSON.stringify(res.body)).not.toMatch(/password|argon2/);
    const log = await AuditLog.findOne({ action: 'ADMIN_CREATED' });
    expect(String(log.actorId)).toBe(rootAdmin.id);
    expect(JSON.stringify(log.metadata)).not.toContain(ADMIN_PASSWORD);
    await adminLogin(ctx, 'staff@example.com').expect(200);
  });

  it('rejects a duplicate email', async () => {
    const res = await post('/admins', root, await newAdmin('root@example.com', 'ADMIN')).expect(409);
    expect(res.body.error.code).toBe('DUPLICATE_RESOURCE');
    expect(await AuditLog.countDocuments({ action: 'ADMIN_CREATED' })).toBe(0);
  });

  it('paginates, searches and filters', async () => {
    await post('/admins', root, await newAdmin('staff@example.com', 'ADMIN')).expect(201);
    const page = await get('/admins?limit=1&sortBy=email&sortOrder=asc', root).expect(200);
    expect(page.body.meta).toEqual({ page: 1, limit: 1, total: 2, totalPages: 2 });
    const found = await get('/admins?search=STAFF&status=ACTIVE&from=2000-01-01T00:00:00Z', root).expect(200);
    expect(found.body.data.map((a) => a.email)).toEqual(['staff@example.com']);
    expect((await get('/admins?search=.*', root).expect(200)).body.data).toHaveLength(0);
    await get('/admins?sortBy=passwordHash', root).expect(400);
  });

  it('ends all sessions when an administrator is disabled', async () => {
    const staff = await createAdmin({ email: 'staff@example.com', role: 'ADMIN' });
    const auth = await loginAs('staff@example.com');
    await patch(`/admins/${staff.id}`, root, { status: 'DISABLED' }).expect(200);
    await get('/roles', auth).expect(401);
    await adminLogin(ctx, 'staff@example.com').expect(403);
  });

  it('prevents changing your own role or status', async () => {
    await patch(`/admins/${rootAdmin.id}`, root, { status: 'DISABLED' }).expect(403);
    await patch(`/admins/${rootAdmin.id}`, root, { name: 'Renamed' }).expect(200);
  });

  it('returns 404 for a missing administrator', async () => {
    await patch('/admins/0123456789abcdef01234567', root, { name: 'Nobody' }).expect(404);
  });
});

describe('privilege escalation is blocked', () => {
  it('cannot grant a permission the actor lacks', async () => {
    const { auth } = await createManager();
    await post('/roles', auth, { name: 'SNEAKY', audience: 'admin', permissions: ['permissions:read'] }).expect(403);
    await post('/roles', auth, { name: 'SNEAKY', audience: 'admin', permissions: ['*'] }).expect(403);
    expect(await Role.exists({ name: 'SNEAKY' })).toBeNull();
  });

  it('cannot assign or create a super admin', async () => {
    const { auth, admin } = await createManager();
    await post('/admins', auth, await newAdmin('evil@example.com', 'SUPER_ADMIN')).expect(403);
    const peer = await createAdmin({ email: 'peer@example.com', role: 'MANAGER' });
    await patch(`/admins/${peer.id}`, auth, { roleId: await roleId('SUPER_ADMIN') }).expect(403);
    await patch(`/admins/${admin.id}`, auth, { roleId: await roleId('SUPER_ADMIN') }).expect(403);
    expect(await Admin.countDocuments({ email: 'evil@example.com' })).toBe(0);
  });

  it('cannot disable or demote a more privileged administrator', async () => {
    const { auth } = await createManager();
    await patch(`/admins/${rootAdmin.id}`, auth, { status: 'DISABLED' }).expect(403);
    await patch(`/admins/${rootAdmin.id}`, auth, { name: 'Pwned' }).expect(403);
  });

  it('cannot edit system roles or mix audiences', async () => {
    await patch(`/roles/${await roleId('SUPER_ADMIN')}`, root, { permissions: [] }).expect(403);
    const res = await post('/roles', root, { name: 'MIXED', audience: 'b2b', permissions: ['admins:manage'] }).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('seeding', () => {
  it('is idempotent and never changes an existing super admin', async () => {
    await seedAccessControl();
    expect(await Role.countDocuments()).toBe(3);
    const first = await seedSuperAdmin({ email: 'owner@example.com', mobile: '9876500001' });
    expect(first.generatedPassword).toBeDefined();
    const second = await seedSuperAdmin({ email: 'owner@example.com', password: 'another-password-123' });
    expect(second.created).toBe(false);
    await adminLogin(ctx, 'owner@example.com', first.generatedPassword).expect(200);
  });
});
