import {
  resolveSettings,
  type SettingValues,
  type SpoolRunoutAway,
  type SpoolRunoutNotice,
} from '@plastic-barrel/core';
import type { SettingsService } from './settings.ts';

/** What a chat is told of a spool that will likely run out (spool runout warning design). */
export interface RunoutChoice {
  notice: SpoolRunoutNotice;
  away: SpoolRunoutAway;
}

/**
 * The choice in force at each of the locations for a person, or with `userId` null for a group chat
 * there: the person's own, else the location's, else the farm's.
 */
export async function runoutSettings(
  settings: Pick<SettingsService, 'valuesForMany' | 'mine'>,
  locationIds: readonly string[],
): Promise<(locationId: string, userId: string | null) => Promise<RunoutChoice>> {
  const values = await settings.valuesForMany(locationIds.map((location) => ({ location })));
  const byLocation = new Map<string, SettingValues>(
    locationIds.map((id, i) => [id, values[i] ?? {}]),
  );
  return async (locationId, userId) => {
    const own: SettingValues =
      userId === null ? {} : { user: { [userId]: await settings.mine(userId) } };
    const resolved = resolveSettings(
      ['spoolRunoutNotice', 'spoolRunoutAway'],
      { ...byLocation.get(locationId), ...own },
      { location: locationId, ...(userId === null ? {} : { user: userId }) },
    );
    return { notice: resolved.spoolRunoutNotice.value, away: resolved.spoolRunoutAway.value };
  };
}
