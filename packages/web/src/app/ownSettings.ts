import {
  BED_SETTING_KEYS,
  type BedSettingKey,
  type SettingKey,
  type Settings,
} from '@plastic-barrel/core';
import type { paths } from '@plastic-barrel/sdk';
import { type QueryClient, queryOptions } from '@tanstack/react-query';
import { type Api, ApiError } from './api.ts';
import { MODELS_KEY, PROFILES_KEY } from './models.ts';
import { PRINTERS_KEY } from './printers.ts';

/** A printer's settings at each level (`GET /api/printers/{id}/settings`). */
export type PrinterSettingLevels =
  paths['/api/printers/{id}/settings']['get']['responses'][200]['content']['application/json'];
/** A printer model's settings at each level (`GET /api/printer-models/{id}/settings`). */
export type ModelSettingLevels =
  paths['/api/printer-models/{id}/settings']['get']['responses'][200]['content']['application/json'];
/** A printer profile's settings at each level (`GET /api/printer-profiles/{id}/settings`). */
export type ProfileSettingLevels =
  paths['/api/printer-profiles/{id}/settings']['get']['responses'][200]['content']['application/json'];
/** The camera light settings (camera light spec, section 7). */
export const LIGHT_SETTING_KEYS = [
  'lightAuto',
  'lightIdleMin',
  'lightOnDelayS',
  'lightOffGraceS',
  'lightControl',
  'lightBrightnessPct',
  'lightColour',
] as const satisfies readonly SettingKey[];
export type LightSettingKey = (typeof LIGHT_SETTING_KEYS)[number];
/**
 * The service file settings (M2c): which files a printer holds, how their pictures are drawn, and
 * whether a repeat stops on a spool that may run short, which the same block shows.
 */
export const SERVICE_SETTING_KEYS = [
  'serviceFileCleared',
  'serviceFileAllRejected',
  'serviceFileSomeRejected',
  'serviceFileRepeat',
  'repeatStopsOnShortSpool',
  'serviceFileSpoolReplaced',
  'serviceFileRepair',
  'serviceFileRepairAllRejected',
  'serviceThumbnails',
  'serviceThumbnailStyle',
] as const satisfies readonly SettingKey[];
export type ServiceSettingKey = (typeof SERVICE_SETTING_KEYS)[number];
/**
 * The macros of the maintenance actions and the macro allow-list (printer control spec 6.1, 7.1),
 * the screw tolerance, the cold pull temperatures (6.5) and the manual reminder (3.4).
 */
export const MAINTENANCE_SETTING_KEYS = [
  'loadFilamentMacro',
  'unloadFilamentMacro',
  'levelMacro',
  'bedMeshMacro',
  'screwsTiltMacro',
  'coldPullMacro',
  'allowedMacros',
  'screwsToleranceMm',
  'coldPullHotC',
  'coldPullColdC',
  'manualReminderMin',
] as const satisfies readonly SettingKey[];
export type MaintenanceSettingKey = (typeof MAINTENANCE_SETTING_KEYS)[number];
/** The quirks of a printer and its own Klipper config (F213 design 7). */
export const QUIRK_SETTING_KEYS = [
  'quirkBoardFan',
  'quirkScreenPrepares',
  'klipperConfigText',
] as const satisfies readonly SettingKey[];
export type QuirkSettingKey = (typeof QUIRK_SETTING_KEYS)[number];
/** The settings a model, a profile and a printer may set for themselves. */
export type OwnSettingKey =
  | 'coolingMin'
  | 'offlineNotifyMin'
  | 'linkLossIdleS'
  | 'linkLossPrintingMin'
  | 'leftOnWarnMin'
  | 'pausedHotNozzle'
  | 'visitNozzleHeat'
  | 'preheatMin'
  | 'startMeshMin'
  | 'homeWhileHeating'
  | 'cameraBedCheck'
  | 'runoutExtraMm'
  | 'hostTemperatureLimitC'
  | 'mcuTemperatureLimitC'
  | 'startCost'
  | 'printerFileNamesUtf8'
  | 'printerPathPrefix'
  | 'printerKeepFreeMiB'
  | 'printerKeepFreePct'
  | 'printerDeleteOthersFiles'
  | BedSettingKey
  | LightSettingKey
  | 'cameraAccess'
  | ServiceSettingKey
  | MaintenanceSettingKey
  | QuirkSettingKey;
/** A model's, a profile's or a printer's own values; null inherits. */
export type OwnValues = { [K in OwnSettingKey]: Settings[K] | null };
/** The levels a form sets its own values at. */
export type OwnLevel = 'model' | 'profile' | 'printer';
/** What a level uses while its own value is empty, and the level it comes from. */
export type OwnInherited = {
  [K in OwnSettingKey]: {
    value: Settings[K];
    // Of these settings only the camera access has a location level (spec 4.9.6).
    from: 'farm' | 'model' | 'profile' | (K extends 'cameraAccess' ? 'location' : never);
  };
};

export const OWN_SETTING_KEYS: readonly OwnSettingKey[] = [
  'coolingMin',
  'offlineNotifyMin',
  'linkLossIdleS',
  'linkLossPrintingMin',
  'leftOnWarnMin',
  'pausedHotNozzle',
  'visitNozzleHeat',
  'preheatMin',
  'startMeshMin',
  'homeWhileHeating',
  'cameraBedCheck',
  'runoutExtraMm',
  'hostTemperatureLimitC',
  'mcuTemperatureLimitC',
  'startCost',
  'printerFileNamesUtf8',
  'printerPathPrefix',
  'printerKeepFreeMiB',
  'printerKeepFreePct',
  'printerDeleteOthersFiles',
  ...BED_SETTING_KEYS,
  ...LIGHT_SETTING_KEYS,
  'cameraAccess',
  ...SERVICE_SETTING_KEYS,
  ...MAINTENANCE_SETTING_KEYS,
  ...QUIRK_SETTING_KEYS,
];

export function printerSettingsKey(id: string) {
  return [...PRINTERS_KEY, id, 'settings'] as const;
}

/** Marks every printer's settings stale, after a location its printers follow changed. */
export async function refreshPrinterSettings(queryClient: QueryClient): Promise<void> {
  await queryClient.invalidateQueries({
    queryKey: PRINTERS_KEY,
    predicate: (query) => query.queryKey[2] === 'settings',
  });
}

export function modelSettingsKey(id: string) {
  return [...MODELS_KEY, id, 'settings'] as const;
}

export function profileSettingsKey(id: string) {
  return [...PROFILES_KEY, id, 'settings'] as const;
}

export function printerSettingsQuery(api: Api, id: string) {
  return queryOptions({
    queryKey: printerSettingsKey(id),
    queryFn: async () => {
      const { data, response } = await api.GET('/api/printers/{id}/settings', {
        params: { path: { id } },
      });
      if (data === undefined) throw new ApiError('GET printer settings', response.status);
      return data;
    },
  });
}

export function profileSettingsQuery(api: Api, id: string) {
  return queryOptions({
    queryKey: profileSettingsKey(id),
    queryFn: async () => {
      const { data, response } = await api.GET('/api/printer-profiles/{id}/settings', {
        params: { path: { id } },
      });
      if (data === undefined) throw new ApiError('GET profile settings', response.status);
      return data;
    },
  });
}

export function modelSettingsQuery(api: Api, id: string) {
  return queryOptions({
    queryKey: modelSettingsKey(id),
    queryFn: async () => {
      const { data, response } = await api.GET('/api/printer-models/{id}/settings', {
        params: { path: { id } },
      });
      if (data === undefined) throw new ApiError('GET model settings', response.status);
      return data;
    },
  });
}

/**
 * The levels of one setting in an answer. A model's answer stops at `model`, a profile's at
 * `profile`; a printer's holds all of them.
 */
interface Levels {
  farm: unknown;
  /** Only the camera access of a printer's answer has a location. */
  location?: unknown;
  model: unknown;
  profile?: unknown;
  printer?: unknown;
}

/** The own values in an answer, as a form edits them. */
export function ownValues(
  levels: ModelSettingLevels | ProfileSettingLevels | PrinterSettingLevels,
  level: OwnLevel,
): OwnValues {
  // The keys are the same in every answer; the cast only sets aside the per-key value types.
  const entries = OWN_SETTING_KEYS.map((key) => {
    const setting: Levels = levels[key];
    return [key, setting[level]];
  });
  return Object.fromEntries(entries) as OwnValues;
}

/**
 * What applies to a level while its own value is empty: the nearest level above it that sets a
 * value, else the farm. A printer follows its profile, then its model, then, for the camera access,
 * its location; a profile follows its model; a model follows the farm.
 */
export function inheritedValues(
  levels: ModelSettingLevels | ProfileSettingLevels | PrinterSettingLevels,
  level: OwnLevel,
): OwnInherited {
  const entries = OWN_SETTING_KEYS.map((key) => {
    const setting: Levels = levels[key];
    if (level === 'printer' && setting.profile != null) {
      return [key, { value: setting.profile, from: 'profile' }];
    }
    if (level !== 'model' && setting.model !== null) {
      return [key, { value: setting.model, from: 'model' }];
    }
    if (setting.location != null) return [key, { value: setting.location, from: 'location' }];
    return [key, { value: setting.farm, from: 'farm' }];
  });
  return Object.fromEntries(entries) as OwnInherited;
}

/** Whether a level's printers take UTF-8 in file names, its own value first. */
export function takesUtf8(values: OwnValues, inherited: OwnInherited): boolean {
  return (values.printerFileNamesUtf8 ?? inherited.printerFileNamesUtf8.value) === 'on';
}

/** What a save sends: each value that changed, null to clear one. */
export function ownChanges(draft: OwnValues, stored: OwnValues): Partial<OwnValues> {
  const changes: Record<string, unknown> = {};
  for (const key of OWN_SETTING_KEYS) {
    if (draft[key] !== stored[key]) changes[key] = draft[key];
  }
  return changes as Partial<OwnValues>;
}
