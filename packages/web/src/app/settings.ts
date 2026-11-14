import { useLingui } from '@lingui/react';
import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { switchLocale } from '../i18n/i18n.ts';
import { type Api, ApiError, errorMessage, type SettingsBody, useApi } from './api.ts';

export const SETTINGS_KEY = ['settings'] as const;

export type FarmSettingsChanges = NonNullable<
  paths['/api/settings/farm']['put']['requestBody']
>['content']['application/json'];
export type MySettingsChanges = NonNullable<
  paths['/api/settings/mine']['put']['requestBody']
>['content']['application/json'];

/** The farm values, the user's overrides and what applies to them (`GET /api/settings`). */
export function settingsQuery(api: Api) {
  return queryOptions({
    queryKey: SETTINGS_KEY,
    queryFn: async (): Promise<SettingsBody> => {
      const { data, response } = await api.GET('/api/settings');
      if (data === undefined) throw new ApiError('GET /api/settings', response.status);
      return data;
    },
  });
}

export function useSettings() {
  return useQuery(settingsQuery(useApi()));
}

/** Keeps the app in the user's effective language; the browser language only applies before sign-in. */
export function useEffectiveLanguage(): void {
  const { i18n } = useLingui();
  const language = useSettings().data?.effective.language;
  useEffect(() => {
    if (language !== undefined && language !== i18n.locale) void switchLocale(language, true);
  }, [language, i18n]);
}

/** The zone the user sees times in; undefined (the browser's zone) until the settings arrive. */
export function useTimeZone(): string | undefined {
  return useSettings().data?.effective.timeZone;
}

export type SaveResult = { ok: true } | { ok: false; error: string | null };

/**
 * Saves part of the farm settings (`settings.manage`) or of the user's own; `null` in the user's
 * layer clears an override. The answer replaces the cached settings, so every screen follows at once.
 */
export function useSaveSettings(): {
  farm: (changes: FarmSettingsChanges) => Promise<SaveResult>;
  mine: (changes: MySettingsChanges) => Promise<SaveResult>;
} {
  const api = useApi();
  const queryClient = useQueryClient();
  async function done(
    request: Promise<{ data?: SettingsBody; error?: unknown }>,
  ): Promise<SaveResult> {
    const { data, error } = await request;
    if (data === undefined) return { ok: false, error: errorMessage(error) };
    queryClient.setQueryData(SETTINGS_KEY, data);
    return { ok: true };
  }
  return {
    farm: (changes) => done(api.PUT('/api/settings/farm', { body: changes })),
    mine: (changes) => done(api.PUT('/api/settings/mine', { body: changes })),
  };
}

/**
 * Whether the farm keeps stock (`stockFeature`, M2a spec 3.9). Off hides every stock reading: the
 * Stock menu item and page, stock columns and sections. Saving General replaces the cached settings,
 * so the screens follow at once. Until the settings arrive the answer is false, so nothing about
 * stock flashes up on a farm that has it off.
 */
export function useStockFeature(): boolean {
  return useSettings().data?.effective.stockFeature === 'on';
}
