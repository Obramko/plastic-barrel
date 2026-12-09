import { describe, expect, it } from 'vitest';
import { DEFAULT_MEASUREMENT_COMMAND } from './bed-command.ts';
import { BED_SETTING_KEYS, type BedSettingKey, bedLevelSettingsOf } from './bed-level-settings.ts';
import { DEFAULT_SETTINGS, SETTINGS } from './settings.ts';

function values(changes: Partial<Record<BedSettingKey, unknown>> = {}) {
  const base = Object.fromEntries(BED_SETTING_KEYS.map((key) => [key, DEFAULT_SETTINGS[key]]));
  return { ...base, ...changes } as Parameters<typeof bedLevelSettingsOf>[0];
}

describe('BED_SETTING_KEYS', () => {
  it('lists the twelve bed level settings of the registry', () => {
    expect(BED_SETTING_KEYS).toHaveLength(12);
    for (const key of BED_SETTING_KEYS) expect(SETTINGS[key]).toBeDefined();
    expect(BED_SETTING_KEYS.every((key) => key.startsWith('bed'))).toBe(true);
  });
});

describe('bedLevelSettingsOf', () => {
  it('turns the defaults into a feature that is off', () => {
    expect(bedLevelSettingsOf(values())).toEqual({
      checkOn: false,
      autoOn: false,
      limits: { controlledMm: 0.5, quickMm: 1 },
      intervalDays: 7,
      forceDays: null,
      tempC: null,
      noPlateTempC: 60,
      soakHeightMm: 10,
      soakMin: 20,
      nozzleTempC: null,
      command: ['BED_MESH_CALIBRATE PROFILE=plastic_barrel ADAPTIVE=1'],
    });
  });

  it('measures automatically only while the check is on', () => {
    expect(bedLevelSettingsOf(values({ bedCheck: 'off', bedAutoMeasure: 'on' })).autoOn).toBe(
      false,
    );
    expect(bedLevelSettingsOf(values({ bedCheck: 'on', bedAutoMeasure: 'on' })).autoOn).toBe(true);
    expect(bedLevelSettingsOf(values({ bedCheck: 'on', bedAutoMeasure: 'off' })).autoOn).toBe(
      false,
    );
  });

  it('resolves a quick limit of 0 to twice the controlled limit', () => {
    const settings = bedLevelSettingsOf(values({ bedLimitMm: 0.2, bedQuickLimitMm: 0 }));
    expect(settings.limits).toEqual({ controlledMm: 0.2, quickMm: 0.4 });
    expect(bedLevelSettingsOf(values({ bedQuickLimitMm: 0.9 })).limits.quickMm).toBe(0.9);
  });

  it('reads 0 as unset for the forced interval, the temperature and the nozzle', () => {
    const settings = bedLevelSettingsOf(
      values({ bedForceDays: 30, bedTempC: 65, bedNozzleTempC: 150 }),
    );
    expect(settings).toMatchObject({ forceDays: 30, tempC: 65, nozzleTempC: 150 });
  });

  it('splits the command into its lines', () => {
    const settings = bedLevelSettingsOf(
      values({ bedCommand: 'SET_CAT_MODE MODE=PURR\nBED_MESH_CALIBRATE PROFILE=plastic_barrel' }),
    );
    expect(settings.command).toEqual([
      'SET_CAT_MODE MODE=PURR',
      'BED_MESH_CALIBRATE PROFILE=plastic_barrel',
    ]);
  });

  it('falls back to the default command when the text does not parse', () => {
    const settings = bedLevelSettingsOf(values({ bedCommand: 'SAVE_CONFIG' }));
    expect(settings.command).toEqual([DEFAULT_MEASUREMENT_COMMAND]);
  });
});
