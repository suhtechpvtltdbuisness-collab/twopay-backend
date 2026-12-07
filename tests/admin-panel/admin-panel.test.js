import { AuditLog } from '../../src/modules/audit-logs/audit-log.model.js';
import { Partner } from '../../src/modules/partners/partner.model.js';
import { SupportTicket } from '../../src/modules/support/support.model.js';
import { Wallet, WalletEntry } from '../../src/modules/wallet/wallet.model.js';
import { createPartnerActors } from '../helpers/partner-fixtures.js';
import {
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
let actors;
beforeEach(async () => {
  await resetDatabase();
  ctx = buildTestApp();
  actors = await createPartnerActors(ctx);
});

const url = (path) => `/api/v1/admin${path}`;
const get = (path, auth = actors.root) => ctx.api().get(url(path)).set(auth);
const post = (path, body, auth = actors.root) => ctx.api().post(url(path)).set(auth).send(body);
const patch = (path, body, auth = actors.root) => ctx.api().patch(url(path)).set(auth).send(body);
const del = (path, auth = actors.root) => ctx.api().delete(url(path)).set(auth);

const retailer = (overrides = {}) => ({
  agencyName: 'Lotus Retail',
  businessType: 'TRAVEL',
  firstName: 'Aarav',
  lastName: 'Shah',
  email: 'lotus@example.com',
  mobile: '9876512345',
  ...overrides,
});

/** A retailer added by `auth` and approved by the super admin. */
async function activeRetailer(auth = actors.root, overrides) {
  const created = await post('/partners', retailer(overrides), auth).expect(201);
  await post(`/partners/${created.body.data.id}/approve`, {}).expect(200);
  return created.body.data.id;
}

const movement = (partnerId, overrides = {}) => ({
  partnerId,
  amountPaise: 245000,
  reference: 'INV-1',
  idempotencyKey: 'key-00000001',
  ...overrides,
});

async function organisation() {
  const department = (await post('/departments', { name: 'IT Support' }).expect(201)).body.data;
  const designation = (await post('/designations', { name: 'Executive', departmentId: department.id }).expect(201)).body
    .data;
  return { department, designation };
}

describe('core master and employees', () => {
  it('maintains departments, designations and employees', async () => {
    const { department, designation } = await organisation();
    expect(department.code).toBe('DPT-01');
    expect(designation.department.name).toBe('IT Support');
    await post('/departments', { name: 'it support' }).expect(409);

    const employee = await post('/employees', {
      name: 'Nisha Rao',
      departmentId: department.id,
      designationId: designation.id,
    }).expect(201);
    expect(employee.body.data).toMatchObject({ code: 'EMP-001', status: 'ACTIVE' });
    await patch(`/employees/${employee.body.data.id}`, { status: 'INACTIVE' }).expect(200);
    expect((await get('/employees?status=INACTIVE&search=nisha').expect(200)).body.data).toHaveLength(1);

    const other = (await post('/departments', { name: 'Operator' }).expect(201)).body.data;
    await patch(`/employees/${employee.body.data.id}`, { departmentId: other.id }).expect(400);

    expect((await del(`/departments/${department.id}`).expect(409)).body.error.code).toBe('RESOURCE_IN_USE');
    await del(`/designations/${designation.id}`).expect(409);
    await get(`/departments/${department.id}`).expect(200);
    await del(`/departments/${other.id}`).expect(200);
  });

  it('manages banners and refuses non-HTTPS images', async () => {
    await post('/banners', { title: 'Offer', imageUrl: 'javascript:alert(1)' }).expect(400);
    const banner = await post('/banners', { title: 'Offer', imageUrl: 'https://example.com/a.png' }).expect(201);
    await patch(`/banners/${banner.body.data.id}`, { status: 'INACTIVE' }).expect(200);
    expect((await get('/banners?status=ACTIVE').expect(200)).body.data).toHaveLength(0);
    await del(`/banners/${banner.body.data.id}`).expect(200);
  });

  it('lets an ordinary admin read but not change', async () => {
    await get('/departments', actors.admin).expect(200);
    await post('/departments', { name: 'Nope' }, actors.admin).expect(403);
    await get('/employees', actors.noAccess).expect(403);
  });
});

describe('retailers and wallet', () => {
  it('adds a retailer that still needs approval', async () => {
    const res = await post('/partners', retailer()).expect(201);
    expect(res.body.data).toMatchObject({ code: 'RTR-001', status: 'PENDING_APPROVAL' });
    await post('/wallet/payments', movement(res.body.data.id)).expect(409);
    await post('/partners', retailer()).expect(409);
    const counts = (await get('/partners/summary').expect(200)).body.data;
    expect(counts).toMatchObject({ total: 1, active: 0, pendingApproval: 1 });
  });

  it('pays once per idempotency key and keeps the balance right', async () => {
    const id = await activeRetailer();
    const first = await post('/wallet/payments', movement(id)).expect(201);
    const again = await post('/wallet/payments', movement(id)).expect(201);
    expect(again.body.data.id).toBe(first.body.data.id);
    await post('/wallet/payments', movement(id, { amountPaise: 1 })).expect(409);

    const tooMuch = await post('/wallet/debits', movement(id, { amountPaise: 245001, idempotencyKey: 'key-00000002' }));
    expect(tooMuch.body.error.code).toBe('INSUFFICIENT_BALANCE');
    await post('/wallet/debits', movement(id, { amountPaise: 45000, idempotencyKey: 'key-00000003' })).expect(201);

    const wallet = (await get(`/partners/${id}/wallet`).expect(200)).body.data;
    expect(wallet.balancePaise).toBe(200000);
    expect(wallet.recent.map((e) => e.type)).toEqual(['DEBIT', 'CREDIT']);

    const summary = (await get('/wallet/summary').expect(200)).body.data;
    expect(summary).toMatchObject({ balancePaise: 200000, creditPaise: 245000, debitPaise: 45000 });
    expect(summary.series).toHaveLength(7);
    expect(summary.series.at(-1)).toMatchObject({ successful: 2, balancePaise: 200000 });
    expect(summary.series[0].balancePaise).toBe(0);

    expect((await get('/wallet/transactions?type=DEBIT&search=lotus').expect(200)).body.data).toHaveLength(1);
    const details = await get(`/wallet/transactions/${first.body.data.id}`).expect(200);
    expect(details.body.data).toMatchObject({ code: 'TP-00001', history: [{ status: 'SUCCESSFUL' }] });
  });

  it('survives concurrent payments and debits', async () => {
    const id = await activeRetailer();
    const credits = await Promise.all(
      [1, 2, 3, 4].map((n) => post('/wallet/payments', movement(id, { amountPaise: 100, idempotencyKey: `credit-${n}xx` }))),
    );
    expect(credits.map((r) => r.status)).toEqual([201, 201, 201, 201]);
    const debits = await Promise.all(
      [1, 2, 3, 4].map((n) => post('/wallet/debits', movement(id, { amountPaise: 300, idempotencyKey: `debit-${n}xxx` }))),
    );
    expect(debits.filter((r) => r.status === 201)).toHaveLength(1);
    expect((await Wallet.findOne({ partner: id })).balancePaise).toBe(100);

    const same = await Promise.all(
      [1, 2, 3].map(() => post('/wallet/payments', movement(id, { idempotencyKey: 'same-key-001' }))),
    );
    expect(same.map((r) => r.status)).toEqual([201, 201, 201]);
    expect((await Wallet.findOne({ partner: id })).balancePaise).toBe(245100);
    expect(await WalletEntry.countDocuments()).toBe(6);
  });

  it('keeps the ledger immutable', async () => {
    await expect(WalletEntry.updateOne({}, { amountPaise: 1 })).rejects.toThrow('immutable');
  });

  it('keeps unassigned retailers out of sight and money movement restricted', async () => {
    const mine = await activeRetailer(actors.admin);
    const theirs = await activeRetailer(actors.root, { email: 'cedar@example.com', mobile: '9876512346' });
    await post('/wallet/payments', movement(mine)).expect(201);
    const hidden = await post('/wallet/payments', movement(theirs, { idempotencyKey: 'key-00000002' })).expect(201);

    await post('/wallet/payments', movement(mine, { idempotencyKey: 'key-00000009' }), actors.admin).expect(403);
    const list = (await get('/wallet/transactions', actors.admin).expect(200)).body.data;
    expect(list.map((e) => e.partnerId)).toEqual([mine]);
    expect((await get(`/wallet/transactions?partnerId=${theirs}`, actors.admin).expect(200)).body.data).toEqual([]);
    await get(`/wallet/transactions/${hidden.body.data.id}`, actors.admin).expect(404);
    await get(`/partners/${theirs}/wallet`, actors.admin).expect(404);
    await get(`/members/${theirs}`, actors.admin).expect(404);

    const dashboard = (await get('/dashboard', actors.admin).expect(200)).body.data;
    expect(dashboard.retailers.total).toBe(1);
    expect(dashboard.wallet.balancePaise).toBe(245000);
    const inbox = (await get('/notifications', actors.admin).expect(200)).body.data;
    expect(inbox.some((n) => n.targetId === theirs)).toBe(false);
  });
});

describe('membership, dashboard, tickets and notifications', () => {
  it('lists retailers and employees together', async () => {
    const { department, designation } = await organisation();
    await post('/employees', { name: 'Nisha Rao', departmentId: department.id, designationId: designation.id }).expect(201);
    const id = await activeRetailer();

    const all = await get('/members?sortBy=name&sortOrder=asc').expect(200);
    expect(all.body.data.map((m) => m.userType)).toEqual(['RETAILER', 'EMPLOYEE']);
    expect(all.body.meta.total).toBe(2);
    expect((await get('/members?userType=EMPLOYEE&search=nisha').expect(200)).body.data).toHaveLength(1);
    expect((await get('/members?from=2999-01-01T00:00:00Z').expect(200)).body.meta.total).toBe(0);
    expect((await get(`/members/${id}`).expect(200)).body.data.code).toBe('RTR-001');
    await get('/members', actors.noAccess).expect(403);
  });

  it('hides dashboard sections without permission', async () => {
    await get('/dashboard', actors.noAccess).expect(403);
    await post('/roles', { name: 'VIEWER', audience: 'admin', permissions: ['dashboard:read'] }).expect(201);
    await createAdmin({ email: 'viewer@example.com', role: 'VIEWER' });
    const viewer = bearer(await adminLogin(ctx, 'viewer@example.com').expect(200));
    const res = await get('/dashboard', viewer).expect(200);
    expect(res.body.data).toEqual({
      retailers: null,
      tickets: null,
      wallet: null,
      recentTransactions: null,
      apiBalancePaise: null,
    });
  });

  it('moves tickets through statuses and counts them', async () => {
    const ticket = await SupportTicket.create({ subject: 'Refund', messages: [{ from: 'CUSTOMER', text: 'Help' }] });
    await patch(`/support/tickets/${ticket.id}/status`, { status: 'DISPUTED' }).expect(200);
    expect((await get('/support/tickets/summary').expect(200)).body.data).toMatchObject({ total: 1, disputed: 1 });
    expect((await get(`/support/tickets/${ticket.id}`).expect(200)).body.data.number).toBe('TK-001');
  });

  it('tracks unread notifications', async () => {
    await activeRetailer();
    const inbox = await get('/notifications').expect(200);
    expect(inbox.body.data.map((n) => n.action)).toEqual(['PARTNER_APPROVED', 'PARTNER_CREATED', 'AUTH_LOGIN']);
    expect(inbox.body.meta.unread).toBe(3);
    await post('/notifications/read-all', {}).expect(200);
    expect((await get('/notifications?unread=true').expect(200)).body.data).toEqual([]);
    expect(await AuditLog.countDocuments()).toBeGreaterThan(0);
    expect(await Partner.countDocuments()).toBe(1);
  });
});
