import type { paths } from '@plastic-barrel/sdk';
import { queryOptions } from '@tanstack/react-query';
import { type Api, ApiError } from './api.ts';
import { MODELS_KEY } from './models.ts';
import { PRINTERS_KEY } from './printers.ts';

/** A printer's settings at each level (`GET /api/printers/{id}/settings`). */
export type PrinterSettingLevels =
  paths['/api/printers/{id}/settings']['get']['responses'][200]['content']['application/json'];
/** A printer model's settings at each level (`GET /api/printer-models/{id}/settings`). */
export type ModelSettingLevels =
  paths['/api/printer-models/{id}/settings']['get']['responses'][200]['content']['application/json'];
export type OwnSettingKey = keyof PrinterSettingLevels;
/** A model's or a printer's own values; null inherits. */
export type OwnValues = Record<OwnSettingKey, number | null>;

export const OWN_SETTING_KEYS: readonly OwnSettingKey[] = ['coolingMin', 'offlineNotifyMin'];

export function printerSettingsKey(id: string) {
  return [...PRINTERS_KEY, id, 'settings'] as const;
}

export function modelSettingsKey(id: string) {
  return [...MODELS_KEY, id, 'settings'] as const;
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

/** The own values in an answer, as a form edits them. */
export function ownValues(
  levels: ModelSettingLevels | PrinterSettingLevels,
  level: 'model' | 'printer',
): OwnValues {
  const own = (key: OwnSettingKey) => {
    const setting = levels[key];
    return level === 'printer' && 'printer' in setting ? setting.printer : setting.model;
  };
  return { coolingMin: own('coolingMin'), offlineNotifyMin: own('offlineNotifyMin') };
}

/** What a save sends: each value that changed, null to clear one. */
export function ownChanges(draft: OwnValues, stored: OwnValues): Partial<OwnValues> {
  const changes: Partial<OwnValues> = {};
  for (const key of OWN_SETTING_KEYS) {
    if (draft[key] !== stored[key]) changes[key] = draft[key];
  }
  return changes;
}
