import {
  adminLogin,
  bearer,
  buildTestApp,
  connectTestDependencies,
  createAdmin,
  createPartner,
  customerLogin,
  disconnectTestDependencies,
  partnerLogin,
  resetDatabase,
} from '../helpers/test-app.js';

const AUDIENCES = ['admin', 'b2b', 'b2c'];
let ctx;
const logins = {};

beforeAll(async () => {
  await connectTestDependencies();
  await resetDatabase();
  ctx = buildTestApp();
  await createAdmin();
  await createPartner();
  logins.admin = await adminLogin(ctx).expect(200);
  logins.b2b = await partnerLogin(ctx);
  logins.b2c = await customerLogin(ctx);
});
afterAll(disconnectTestDependencies);

const pairs = AUDIENCES.flatMap((token) => AUDIENCES.filter((api) => api !== token).map((api) => [token, api]));

describe('applications are isolated from each other', () => {
  it.each(AUDIENCES)('%s token works on its own API', async (audience) => {
    await ctx.api().get(`/api/v1/${audience}/auth/me`).set(bearer(logins[audience])).expect(200);
  });

  it.each(pairs)('%s access token is rejected by the %s API', async (token, api) => {
    const res = await ctx.api().get(`/api/v1/${api}/auth/me`).set(bearer(logins[token])).expect(401);
    expect(res.body.error.code).toBe('INVALID_TOKEN');
  });

  it.each(pairs)('%s refresh token cannot be refreshed by the %s API', async (token, api) => {
    const { refreshToken } = logins[token].body.data;
    const res = await ctx.api().post(`/api/v1/${api}/auth/refresh-token`).send({ refreshToken }).expect(401);
    expect(res.body.error.code).toBe('INVALID_TOKEN');
  });

  it('customer and partner tokens cannot reach admin management', async () => {
    for (const audience of ['b2b', 'b2c']) {
      await ctx.api().get('/api/v1/admin/admins').set(bearer(logins[audience])).expect(401);
    }
  });
});
