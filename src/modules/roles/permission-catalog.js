/**
 * Every permission the code enforces. Later phases add their own entries here, and
 * `npm run seed` writes them to the database.
 */
export const PERMISSIONS = [
  { key: '*', audience: 'admin', description: 'Every permission (super admin only)' },
  { key: 'permissions:read', audience: 'admin', description: 'List permissions' },
  { key: 'roles:read', audience: 'admin', description: 'List roles' },
  { key: 'roles:manage', audience: 'admin', description: 'Create and update roles' },
  { key: 'admins:read', audience: 'admin', description: 'List administrators' },
  { key: 'admins:manage', audience: 'admin', description: 'Create and update administrators' },
  { key: 'inquiries:read', audience: 'admin', description: 'View partner inquiries' },
  { key: 'inquiries:manage', audience: 'admin', description: 'Review and reject partner inquiries' },
  { key: 'partners:read', audience: 'admin', description: 'View assigned partners' },
  { key: 'partners:manage', audience: 'admin', description: 'Edit and suspend assigned partners' },
  { key: 'partners:all', audience: 'admin', description: 'Act on every partner, not only assigned ones' },
  { key: 'partners:approve', audience: 'admin', description: 'Approve or reject partners and change their email' },
  { key: 'partners:assign', audience: 'admin', description: 'Assign partners to administrators' },
  { key: 'customers:read', audience: 'admin', description: 'View customers' },
  { key: 'customers:manage', audience: 'admin', description: 'Block and unblock customers' },
  { key: 'orders:read', audience: 'admin', description: 'View bookings, recharges, bills and refunds' },
  { key: 'offers:manage', audience: 'admin', description: 'Create and update offers' },
  { key: 'support:read', audience: 'admin', description: 'View support tickets' },
  { key: 'support:manage', audience: 'admin', description: 'Reply to support tickets' },
];

export const SYSTEM_ROLES = [
  { name: 'SUPER_ADMIN', audience: 'admin', description: 'Full platform access', permissions: ['*'] },
  {
    name: 'ADMIN',
    audience: 'admin',
    description: 'Handles inquiries, assigned partners and customers',
    permissions: [
      'permissions:read',
      'roles:read',
      'admins:read',
      'inquiries:read',
      'inquiries:manage',
      'partners:read',
      'partners:manage',
      'customers:read',
      'customers:manage',
      'orders:read',
      'offers:manage',
      'support:read',
      'support:manage',
    ],
  },
  { name: 'B2B_PARTNER', audience: 'b2b', description: 'Default partner role', permissions: [] },
];
