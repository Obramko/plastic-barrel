/**
 * The pages that open a printer's settings, so its way back and where it goes after deleting the
 * printer match where the user came from. Without one, the settings page counts as opened directly.
 */
export const SETTINGS_ORIGINS = ['farm-edit', 'printer'] as const;

export type SettingsOrigin = (typeof SETTINGS_ORIGINS)[number];

export interface SettingsSearch {
  from?: SettingsOrigin;
}

/** Keeps `from` only when it names a known origin; anything else is dropped. */
export function settingsSearch(search: Record<string, unknown>): SettingsSearch {
  const { from } = search;
  return SETTINGS_ORIGINS.some((origin) => origin === from) ? { from: from as SettingsOrigin } : {};
}
