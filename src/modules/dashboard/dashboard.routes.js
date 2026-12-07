import { z } from 'zod';
import { defineRoute } from '../../docs/route.js';
import { holds } from '../partners/partner.scope.js';
import { countRetailers, retailerCounts } from '../partners/partner.summary.js';
import { countTickets, ticketCounts } from '../support/support.summary.js';
import { days, entryData, summaryData, toEntry } from '../wallet/wallet.views.js';

const dashboardData = z.object({
  retailers: retailerCounts.nullable(),
  tickets: ticketCounts.nullable(),
  wallet: summaryData.nullable(),
  recentTransactions: z.array(entryData).nullable(),
  // No upstream API provider is connected, so there is no balance to report.
  apiBalancePaise: z.number().int().nullable(),
});

export function dashboardRoutes({ wallet }) {
  return [
    defineRoute({
      method: 'get',
      path: '/admin/dashboard',
      tag: 'Admin Dashboard',
      summary: 'Dashboard overview',
      description:
        'A section is `null` when you lack its permission (`partners:read`, `support:read`, `wallet:read`). Load balance is `wallet.balancePaise`; the chart is `wallet.series`. `apiBalancePaise` stays `null` until a provider is integrated.',
      auth: { audience: 'admin', permission: 'dashboard:read' },
      request: { query: z.strictObject({ days }) },
      success: { data: dashboardData },
      handler: async ({ query, req }) => {
        const when = (permission, work) => (holds(req.auth, permission) ? work() : null);
        const [retailers, tickets, summary, recent] = await Promise.all([
          when('partners:read', () => countRetailers(req.auth)),
          when('support:read', countTickets),
          when('wallet:read', () => wallet.summary(req.auth, query.days)),
          when('wallet:read', () => wallet.list(req.auth, { page: 1, limit: 10, sortBy: 'createdAt', sortOrder: 'desc' })),
        ]);
        return {
          data: {
            retailers,
            tickets,
            wallet: summary,
            recentTransactions: recent && recent.items.map(toEntry),
            apiBalancePaise: null,
          },
        };
      },
    }),
  ];
}
