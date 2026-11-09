/** The parts of the account page; the first has no `tab` in its address. */
export const ACCOUNT_TABS = [
  'general',
  'visits',
  'schedule',
  'lights',
  'notifications',
  'personalisation',
  'password',
  'tokens',
] as const;

export type AccountTab = (typeof ACCOUNT_TABS)[number];

export interface AccountSearch {
  tab?: Exclude<AccountTab, 'general'>;
}

/** Keeps `tab` only when it names a tab other than the first, so a link can open it. */
export function accountSearch(search: Record<string, unknown>): AccountSearch {
  for (const tab of ACCOUNT_TABS) {
    if (tab !== 'general' && tab === search.tab) return { tab };
  }
  return {};
}
