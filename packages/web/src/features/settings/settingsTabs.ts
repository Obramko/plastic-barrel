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
  'kiosks',
  'system',
] as const;

export type FarmSettingsTab = (typeof FARM_SETTINGS_TABS)[number];

/** The sections of the External services tab; a link can name one. */
export const EXTERNAL_SERVICE_SECTIONS = [
  'spoolman',
  'github',
  'telegram',
  'google',
  'ai',
] as const;

export type ExternalServiceSection = (typeof EXTERNAL_SERVICE_SECTIONS)[number];

/** The sections of the System tab; a link can name one. */
export const SYSTEM_SECTIONS = ['health', 'logs', 'backup'] as const;

export type SystemSection = (typeof SYSTEM_SECTIONS)[number];

export interface FarmSettingsSearch {
  tab?: Exclude<FarmSettingsTab, 'general'>;
  section?: ExternalServiceSection | SystemSection | undefined;
}

/**
 * Keeps `tab` only when it names a tab other than the first, so a link can open it, and `section`
 * only when it names a section of the External services or the System tab.
 */
export function farmSettingsSearch(search: Record<string, unknown>): FarmSettingsSearch {
  for (const tab of FARM_SETTINGS_TABS) {
    if (tab === 'general' || tab !== search.tab) continue;
    // Named even when empty: the router keeps a key this leaves out, valid or not.
    const section =
      tab === 'external-services'
        ? EXTERNAL_SERVICE_SECTIONS.find((name) => name === search.section)
        : tab === 'system'
          ? SYSTEM_SECTIONS.find((name) => name === search.section)
          : undefined;
    return { tab, section };
  }
  return {};
}
