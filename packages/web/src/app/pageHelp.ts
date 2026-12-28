import type { RegisteredRouter } from '@tanstack/react-router';
import type { AccountTab } from '../features/account/accountTabs.ts';
import type { FarmSettingsTab } from '../features/settings/settingsTabs.ts';

type Tab = AccountTab | FarmSettingsTab;
type PageId = Exclude<keyof RegisteredRouter['routesById'], '__root__'>;

/**
 * The page of `docs/user` that describes each page of the app, without the language and `.md`; by
 * tab where the tabs have pages of their own. A page the documentation does not describe is left
 * out and shows no "?". A test checks that every page named here exists.
 */
export const PAGE_HELP: Partial<Record<PageId, string | Partial<Record<Tab, string>>>> = {
  '/': 'daily-work/your-day',
  '/farm/edit': 'getting-started/printers',
  '/condition': 'daily-work/printer-condition',
  '/printers/$printerId': 'daily-work/printer-control',
  '/printers/$printerId/settings': 'getting-started/printers',
  '/access': 'getting-started/first-sign-in',
  '/settings': {
    general: 'getting-started/first-sign-in',
    locations: 'getting-started/first-sign-in',
    scheduler: 'daily-work/scheduler',
    kiosks: 'daily-work/kiosk',
  },
  '/printer-models': 'getting-started/printers',
  '/printer-models/import': 'getting-started/printers',
  '/orders': 'daily-work/orders',
  '/orders/new': 'daily-work/orders',
  '/orders/$orderId': 'daily-work/orders',
  '/orders/$orderId/edit': 'daily-work/orders',
  '/queues': 'daily-work/queues',
  '/needs-details': 'daily-work/clear-plates',
  '/parts': 'getting-started/first-print',
  '/parts/$partId': 'getting-started/first-print',
  '/products': 'getting-started/first-print',
  '/products/$productId': 'getting-started/first-print',
  '/plates': 'getting-started/first-print',
  '/plates/$plateId': 'getting-started/first-print',
  '/plates/$plateId/fill': 'daily-work/fill-the-bed',
  '/filaments': 'getting-started/spoolman',
  '/print-blocks': 'daily-work/holds-and-blocks',
  '/rejects': 'daily-work/rejects',
  '/decision-log': 'daily-work/scheduler',
  '/calendar': 'daily-work/presence',
  '/print-schedule': 'daily-work/scheduler',
  '/account': { schedule: 'daily-work/presence', 'ai-clients': 'getting-started/ai-clients' },
  '/notification-settings': 'daily-work/notification-settings',
  '/pair': 'daily-work/kiosk',
};

/** The documentation page of the page at a route and its `tab`, or null when it has none. */
export function helpPageOf(routeId: string, search: { tab?: unknown }): string | null {
  const help = PAGE_HELP[routeId as PageId];
  if (help === undefined || typeof help === 'string') return help ?? null;
  return help[(search.tab ?? 'general') as Tab] ?? null;
}
