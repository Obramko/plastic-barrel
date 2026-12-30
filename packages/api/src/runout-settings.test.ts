import { FARM_TARGET, type SettingValues } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { runoutSettings } from './runout-settings.ts';

const farm = { [FARM_TARGET]: { spoolRunoutAway: 'at_once' as const } };
const stored: Record<string, SettingValues> = {
  cattery: { farm, location: { cattery: { spoolRunoutNotice: 'line' } } },
  attic: { farm },
};
const settings = {
  valuesForMany: async (contexts: ReadonlyArray<{ location?: string }>) =>
    contexts.map(({ location = '' }) => stored[location] ?? {}),
  mine: async (userId: string) =>
    userId === 'ann'
      ? { spoolRunoutNotice: 'visit' as const, spoolRunoutAway: 'farewell' as const }
      : {},
};

describe('runoutSettings', () => {
  it('takes the person’s choice, then the location’s, then the farm’s', async () => {
    const choice = await runoutSettings(settings, ['cattery', 'attic']);
    expect(await choice('cattery', 'ann')).toEqual({ notice: 'visit', away: 'farewell' });
    expect(await choice('cattery', 'bob')).toEqual({ notice: 'line', away: 'at_once' });
    expect(await choice('attic', 'bob')).toEqual({ notice: 'visit', away: 'at_once' });
  });

  it('a group chat follows the location, else the farm', async () => {
    const choice = await runoutSettings(settings, ['cattery', 'attic']);
    expect(await choice('cattery', null)).toEqual({ notice: 'line', away: 'at_once' });
    expect(await choice('attic', null)).toEqual({ notice: 'visit', away: 'at_once' });
  });
});
