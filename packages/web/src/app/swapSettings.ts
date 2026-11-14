import type { SettingKey, Settings } from '@plastic-barrel/core';
import type { paths } from '@plastic-barrel/sdk';
import type { QueryClient } from '@tanstack/react-query';
import type { PrinterSettingLevels } from './ownSettings.ts';
import { PLACES_KEY, PRINTERS_KEY } from './printers.ts';

/** A location's settings at each level (`GET /api/settings/location/{id}`). */
export type LocationSettingLevels =
  paths['/api/settings/location/{id}']['get']['responses'][200]['content']['application/json'];
/** A place's settings at each level (`GET /api/settings/place/{id}`). */
export type PlaceSettingLevels =
  paths['/api/settings/place/{id}']['get']['responses'][200]['content']['application/json'];

/**
 * How the scheduler chooses the next plate (scheduler spec 6.3, 6.5 and 3.5). They go by where a
 * printer stands: the farm, its location, its place and the printer itself (ADR 0013 `equipment`).
 */
export const SWAP_SETTING_KEYS = [
  'swapStrategy',
  'swapThresholdMin',
  'reservationMinSavingMin',
] as const satisfies readonly SettingKey[];
export type SwapSettingKey = (typeof SWAP_SETTING_KEYS)[number];
/** The levels below the farm that set these settings. */
export type SwapLevel = 'location' | 'place' | 'printer';
/** A level's own values; null follows the level above. */
export type SwapValues = { [K in SwapSettingKey]: Settings[K] | null };
/** What a level uses while its own value is empty, and the level it comes from. */
export type SwapInherited = {
  [K in SwapSettingKey]: { value: Settings[K]; from: 'farm' | 'location' | 'place' };
};

type Answer = LocationSettingLevels | PlaceSettingLevels | PrinterSettingLevels;

/** The levels of one setting in an answer; a location's stops at `location`, a place's at `place`. */
interface Levels {
  farm: unknown;
  location: unknown;
  place?: unknown;
  printer?: unknown;
}

/** The level's own values in an answer, as a form edits them. */
export function swapValues(answer: Answer, level: SwapLevel): SwapValues {
  // The keys are the same in every answer; the cast only sets aside the per-key value types.
  const entries = SWAP_SETTING_KEYS.map((key) => {
    const setting: Levels = answer[key];
    return [key, setting[level] ?? null];
  });
  return Object.fromEntries(entries) as SwapValues;
}

/**
 * What applies to a level while its own value is empty: the nearest level above it that sets a
 * value, else the farm. A printer follows its place, then its location; a place follows its
 * location; a location follows the farm.
 */
export function swapInherited(answer: Answer, level: SwapLevel): SwapInherited {
  const entries = SWAP_SETTING_KEYS.map((key) => {
    const setting: Levels = answer[key];
    if (level === 'printer' && setting.place != null) {
      return [key, { value: setting.place, from: 'place' }];
    }
    if (level !== 'location' && setting.location != null) {
      return [key, { value: setting.location, from: 'location' }];
    }
    return [key, { value: setting.farm, from: 'farm' }];
  });
  return Object.fromEntries(entries) as SwapInherited;
}

/** What a save sends: each value that changed, null to clear one. */
export function swapChanges(draft: SwapValues, stored: SwapValues): Partial<SwapValues> {
  const changes: Record<string, unknown> = {};
  for (const key of SWAP_SETTING_KEYS) {
    if (draft[key] !== stored[key]) changes[key] = draft[key];
  }
  return changes as Partial<SwapValues>;
}

/** Where a place's own settings are kept in the query cache. */
export function placeSettingsKey(id: string) {
  return [...PLACES_KEY, id, 'settings'] as const;
}

/** Marks every printer's settings stale, after a location or a place its printers follow changed. */
export async function refreshPrinterSettings(queryClient: QueryClient): Promise<void> {
  await queryClient.invalidateQueries({
    queryKey: PRINTERS_KEY,
    predicate: (query) => query.queryKey[2] === 'settings',
  });
}
