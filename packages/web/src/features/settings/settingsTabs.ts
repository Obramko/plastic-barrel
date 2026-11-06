/** The parts of the farm settings page; the first has no `tab` in its address. */
export const FARM_SETTINGS_TABS = [
  'general',
  'maintenance',
  'personalisation',
  'lights',
  'locations',
  'scheduler',
  'power',
  'external-services',
  'files',
] as const;

export type FarmSettingsTab = (typeof FARM_SETTINGS_TABS)[number];

export interface FarmSettingsSearch {
  tab?: Exclude<FarmSettingsTab, 'general'>;
}

/** Keeps `tab` only when it names a tab other than the first, so a link can open it. */
export function farmSettingsSearch(search: Record<string, unknown>): FarmSettingsSearch {
  for (const tab of FARM_SETTINGS_TABS) {
    if (tab !== 'general' && tab === search.tab) return { tab };
  }
  return {};
}
