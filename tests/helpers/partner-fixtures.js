import { PartnerInquiry } from '../../src/modules/partner-inquiries/inquiry.model.js';
import { Role } from '../../src/modules/roles/role.model.js';
import { adminLogin, bearer, createAdmin } from './test-app.js';

export const inquiryBody = (overrides = {}) => ({
  agencyName: 'Example Travels',
  businessType: 'TRAVEL',
  firstName: 'Asha',
  lastName: 'Rao',
  email: 'asha@example.com',
  mobile: '9876501234',
  state: 'Karnataka',
  city: 'Bengaluru',
  pincode: '560001',
  message: 'We would like to partner.',
  ...overrides,
});

/** A super admin, two ordinary admins and one admin with no permissions, all signed in. */
export async function createPartnerActors(ctx) {
  await Role.create({ name: 'NOTHING', audience: 'admin', permissions: [] });
  const signIn = async (email, role) => {
    const account = await createAdmin({ email, role });
    return { account, auth: bearer(await adminLogin(ctx, email).expect(200)) };
  };
  const root = await signIn('root@example.com', 'SUPER_ADMIN');
  const admin = await signIn('admin@example.com', 'ADMIN');
  const other = await signIn('other@example.com', 'ADMIN');
  const none = await signIn('none@example.com', 'NOTHING');
  return {
    root: root.auth,
    admin: admin.auth,
    adminAccount: admin.account,
    otherAdmin: other.auth,
    otherAdminAccount: other.account,
    noAccess: none.auth,
  };
}

/** Submits an inquiry and moves it to review; returns the new partner's id. */
export async function startReview(ctx, auth) {
  await ctx.api().post('/api/v1/b2b/partner-inquiries').send(inquiryBody()).expect(201);
  const inquiry = await PartnerInquiry.findOne();
  const res = await ctx
    .api()
    .patch(`/api/v1/admin/partner-inquiries/${inquiry.id}/status`)
    .set(auth)
    .send({ status: 'UNDER_REVIEW' })
    .expect(200);
  return res.body.data.partnerId;
}
