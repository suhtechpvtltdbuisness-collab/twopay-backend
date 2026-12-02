/*
 * Builds a Postman v2.1 collection meant to be handed to frontend developers: one folder per
 * tag, with ids and tokens captured from responses. It carries no saved example responses.
 * It must never contain a real credential.
 */
const INTRO = `REST API for the B2B partner, B2C customer and admin applications.

**Setup**
1. Open the collection's *Variables* tab.
2. Set \`baseUrl\` to the API server (default http://localhost:4000).
3. Set \`adminEmail\`/\`adminPassword\` and \`partnerUsername\`/\`partnerPassword\` (ask the backend developer).

**Signing in**
- Admin: run *Admin Auth: login*.
- Partner: run *B2B Auth: new CAPTCHA*, read the image, put the text in \`b2bCaptchaAnswer\`, then run *B2B Auth: login*.
- Customer: run *B2C Auth: send OTP*, then *verify OTP and sign in*. On a development server with OTP_DEV_MODE the OTP is filled in for you; otherwise set \`b2cOtp\`.

Tokens and record ids are saved to variables automatically. For ids, run the matching *List* request first.

**Browsers differ from Postman:** a browser receives the refresh token as an httpOnly cookie, not in the body.`;

/** Variables a person fills in. Anything else starts empty and is filled by responses. */
const DEFAULTS = {
  adminEmail: 'admin@example.com',
  partnerUsername: 'demo.partner',
  customerMobile: '9876543210',
  inquiryEmail: 'applicant@example.com',
  inquiryMobile: '9876501234',
  newStaffEmail: 'staff@example.com',
};

const PATH_ID = {
  '/admin/roles': 'roleId',
  '/admin/admins': 'staffAdminId',
  '/admin/partner-inquiries': 'inquiryId',
  '/admin/partners': 'partnerId',
  '/admin/customers': 'customerId',
};

/** Request bodies and queries that use variables in place of the documented example values. */
const BODY_VARIABLES = {
  'post /admin/auth/login': { email: '{{adminEmail}}', password: '{{adminPassword}}' },
  'post /admin/auth/forgot-password': { email: '{{adminEmail}}' },
  'post /admin/auth/reset-password': { token: '{{resetToken}}' },
  'post /b2b/auth/captcha/verify': { captchaAnswer: '{{b2bCaptchaAnswer}}' },
  'post /b2b/auth/login': {
    username: '{{partnerUsername}}',
    password: '{{partnerPassword}}',
    captchaAnswer: '{{b2bCaptchaAnswer}}',
  },
  'post /b2b/auth/forgot-password': { username: '{{partnerUsername}}', captchaAnswer: '{{b2bCaptchaAnswer}}' },
  'post /b2b/auth/reset-password': { token: '{{resetToken}}' },
  'post /b2c/auth/send-otp': { mobile: '{{customerMobile}}' },
  'post /b2c/auth/verify-otp': { otp: '{{b2cOtp}}' },
  'post /b2b/partner-inquiries': { email: '{{inquiryEmail}}', mobile: '{{inquiryMobile}}' },
  'post /admin/admins': { email: '{{newStaffEmail}}', roleId: '{{adminRoleId}}' },
  'patch /admin/partners/:id/assignment': { adminId: '{{staffAdminId}}' },
  // The documented example disables an account; running it by accident should be harmless.
  'patch /admin/admins/:id': { name: 'Staff Member', status: 'ACTIVE' },
};

const REQUIRED_QUERY = {
  'get /b2b/partner-inquiries/status': { referenceNumber: '{{inquiryReference}}', mobile: '{{inquiryMobile}}' },
};

/** variable -> JavaScript expression over the response `data`. */
const authSaves = (audience) => ({
  [`${audience}Token`]: 'data.accessToken',
  [`${audience}RefreshToken`]: 'data.refreshToken',
});
const SAVES = {
  'post /admin/auth/login': authSaves('admin'),
  'post /admin/auth/refresh-token': authSaves('admin'),
  'post /b2b/auth/login': authSaves('b2b'),
  'post /b2b/auth/refresh-token': authSaves('b2b'),
  'post /b2c/auth/verify-otp': { ...authSaves('b2c'), customerId: 'data.user && data.user.id' },
  'post /b2c/auth/refresh-token': authSaves('b2c'),
  'get /b2b/auth/captcha': { b2bCaptchaId: 'data.captchaId' },
  'post /b2c/auth/send-otp': { b2cRequestId: 'data.requestId', b2cOtp: 'data.devOtp' },
  'post /b2c/auth/resend-otp': { b2cOtp: 'data.devOtp' },
  'get /admin/roles': { adminRoleId: "(data.find((r) => r.name === 'ADMIN') || {}).id" },
  'post /admin/roles': { roleId: 'data.id' },
  'post /admin/admins': { staffAdminId: 'data.id' },
  'post /b2b/partner-inquiries': { inquiryReference: 'data.referenceNumber' },
  'get /admin/partner-inquiries': { inquiryId: 'data[0] && data[0].id' },
  'patch /admin/partner-inquiries/:id/status': { partnerId: 'data.partnerId' },
  'get /admin/partners': { partnerId: 'data[0] && data[0].id' },
  'get /admin/customers': { customerId: 'data[0] && data[0].id' },
};

/** Within a folder: sign in first, sign out last. */
const AUTH_ORDER = [
  'captcha',
  'captcha/verify',
  'login',
  'send-otp',
  'resend-otp',
  'verify-otp',
  'me',
  'refresh-token',
  'forgot-password',
  'reset-password',
  'logout',
];

const saveScript = (saves) => [
  {
    listen: 'test',
    script: {
      type: 'text/javascript',
      exec: [
        'if (pm.response.code < 300) {',
        '  const data = pm.response.json().data;',
        ...Object.entries(saves).flatMap(([name, expression]) => [
          `  const ${name} = ${expression};`,
          `  if (${name}) pm.collectionVariables.set('${name}', ${name});`,
        ]),
        '}',
      ],
    },
  },
];

function describe(route, operation) {
  const errors = Object.entries(operation.responses)
    .filter(([status]) => Number(status) >= 400)
    .map(([status, response]) => `- ${status}: ${response.description.replaceAll('<br>', '; ')}`);
  return [
    route.description,
    `**Authentication:** ${route.auth ? `${route.auth.audience} access token` : 'none'}`,
    route.auth?.permission ? `**Permission:** \`${route.auth.permission}\`` : null,
    `**Errors**\n${errors.join('\n')}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

function buildRequest(route, operation) {
  const key = `${route.method} ${route.path}`;
  const idVariable = PATH_ID[route.path.split('/:')[0]];
  const path = `/api/v1${route.path}`;

  const required = REQUIRED_QUERY[key] ?? {};
  const query = operation.parameters
    .filter((p) => p.in === 'query')
    .map((p) =>
      required[p.name]
        ? { key: p.name, value: required[p.name] }
        : { key: p.name, value: String(p.schema.default ?? p.schema.enum?.[0] ?? ''), disabled: true },
    );
  const variable = route.path.includes('/:id') ? [{ key: 'id', value: `{{${idVariable}}}` }] : [];
  const active = query.filter((q) => !q.disabled).map((q) => `${q.key}=${q.value}`);
  const body = operation.requestBody ? { ...route.example, ...BODY_VARIABLES[key] } : null;

  return {
    method: route.method.toUpperCase(),
    description: describe(route, operation),
    auth: route.auth
      ? { type: 'bearer', bearer: [{ key: 'token', value: `{{${route.auth.audience}Token}}`, type: 'string' }] }
      : { type: 'noauth' },
    header: body ? [{ key: 'Content-Type', value: 'application/json' }] : [],
    ...(body
      ? { body: { mode: 'raw', raw: JSON.stringify(body, null, 2), options: { raw: { language: 'json' } } } }
      : {}),
    url: {
      raw: `{{baseUrl}}${path}${active.length ? `?${active.join('&')}` : ''}`,
      host: ['{{baseUrl}}'],
      path: path.split('/').filter(Boolean),
      ...(query.length ? { query } : {}),
      ...(variable.length ? { variable } : {}),
    },
  };
}

const authRank = (route) => AUTH_ORDER.indexOf(route.path.split('/auth/')[1] ?? '');

export function buildPostmanCollection(routes, openapi, baseUrl) {
  const folders = new Map();
  // Sorting is stable, so routes outside the auth folders keep their declared order.
  const ordered = [...routes].sort((a, b) => (a.tag === b.tag ? authRank(a) - authRank(b) : 0));

  for (const route of ordered) {
    const key = `${route.method} ${route.path}`;
    const operation = openapi.paths[`/api/v1${route.path.replace(/:(\w+)/g, '{$1}')}`][route.method];
    const request = buildRequest(route, operation);
    const item = {
      name: route.summary,
      ...(SAVES[key] ? { event: saveScript(SAVES[key]) } : {}),
      request,
      response: [],
    };
    folders.set(route.tag, [...(folders.get(route.tag) ?? []), item]);
  }

  const item = [...folders].map(([name, requests]) => ({ name, item: requests }));
  const used = new Set([...JSON.stringify(item).matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]));
  used.delete('baseUrl');

  return {
    info: {
      name: 'TwoPay-like Platform API',
      description: INTRO,
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    variable: [
      { key: 'baseUrl', value: baseUrl },
      ...[...new Set([...used, ...Object.keys(DEFAULTS)])].sort().map((key) => ({ key, value: DEFAULTS[key] ?? '' })),
    ],
    item,
  };
}
