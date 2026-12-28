/**
 * The permission that changes a production page also shows it (spec 6.2c): whoever may change orders
 * sees them without holding `orders.view` as well. Keyed by the permission that includes the view.
 */
export const INCLUDED_VIEWS: Readonly<Record<string, string>> = {
  'orders.manage': 'orders.view',
  'queues.manage': 'queues.view',
  'queues.rows': 'queues.view',
  'catalog.manage': 'catalog.view',
  'catalog.merge': 'catalog.view',
  'prints.reject': 'rejects.view',
  'presence.manage': 'presence.view',
  'presence.report': 'presence.view',
  'teams.manage': 'presence.view',
};

/** The permissions held plus the views they include, each once, sorted by name. */
export function withIncludedViews(permissions: Iterable<string>): string[] {
  const held = new Set(permissions);
  for (const permission of [...held]) {
    const view = INCLUDED_VIEWS[permission];
    if (view !== undefined) held.add(view);
  }
  return [...held].sort();
}

/** Every permission that includes this view, in the order above; empty when none does. */
export function includersOf(view: string): string[] {
  return Object.entries(INCLUDED_VIEWS)
    .filter(([, included]) => included === view)
    .map(([permission]) => permission);
}

/** The first permission that includes this view, or null when none does. */
export function includedBy(view: string): string | null {
  return Object.entries(INCLUDED_VIEWS).find(([, included]) => included === view)?.[0] ?? null;
}
