import { describe, expect, it } from 'vitest';
import {
  isValidSetting,
  resolveSetting,
  SETTINGS,
  type SettingValues,
  settingDefinition,
} from '../settings.ts';
import type { LightTuning } from './light.ts';
import { resolveLightSettings, tuningFor } from './settings.ts';

const PRINTER = { printer: 'luna', model: 'cat-m', profile: 'cat-p' };

describe('the camera light settings', () => {
  it('lightAuto defaults to off at the farm', () => {
    expect(SETTINGS.lightAuto.default).toBe('off');
    expect(SETTINGS.lightAuto.scopes).toEqual(['farm', 'model', 'profile', 'printer', 'user']);
    expect(resolveLightSettings({}, PRINTER).auto).toBe(false);
  });

  it('lightIdleMin accepts 0 (never) and 720 and rejects -1 and 721', () => {
    expect(isValidSetting('lightIdleMin', 0)).toBe(true);
    expect(isValidSetting('lightIdleMin', 720)).toBe(true);
    expect(isValidSetting('lightIdleMin', -1)).toBe(false);
    expect(isValidSetting('lightIdleMin', 721)).toBe(false);
  });

  it('lightBrightnessPct rejects 0 and 101', () => {
    expect(isValidSetting('lightBrightnessPct', 1)).toBe(true);
    expect(isValidSetting('lightBrightnessPct', 100)).toBe(true);
    expect(isValidSetting('lightBrightnessPct', 0)).toBe(false);
    expect(isValidSetting('lightBrightnessPct', 101)).toBe(false);
  });

  it('lightColour rejects a colour that is not #rrggbb', () => {
    expect(isValidSetting('lightColour', '#ffaa00')).toBe(true);
    expect(isValidSetting('lightColour', '#FFAA00')).toBe(true);
    expect(isValidSetting('lightColour', 'ffaa00')).toBe(false);
    expect(isValidSetting('lightColour', '#fa0')).toBe(false);
    expect(isValidSetting('lightColour', '#ffaa00ff')).toBe(false);
    expect(isValidSetting('lightColour', 'orange')).toBe(false);
  });

  it('the delay, grace and control settings are bounded and set like the catalog', () => {
    for (const key of ['lightOnDelayS', 'lightOffGraceS', 'lightControl', 'lightBrightnessPct']) {
      expect(SETTINGS[key as 'lightControl'].scopes, key).toEqual([
        'farm',
        'model',
        'profile',
        'printer',
      ]);
    }
    expect(isValidSetting('lightOnDelayS', 60)).toBe(true);
    expect(isValidSetting('lightOnDelayS', 61)).toBe(false);
    expect(isValidSetting('lightOffGraceS', 600)).toBe(true);
    expect(isValidSetting('lightOffGraceS', 601)).toBe(false);
    expect(isValidSetting('lightControl', 'enforced')).toBe(true);
    expect(isValidSetting('lightControl', 'none')).toBe(false);
  });
});

describe('resolveLightSettings', () => {
  it('resolves the defaults when nothing is stored', () => {
    expect(resolveLightSettings({}, PRINTER)).toEqual({
      auto: false,
      idleLimitS: 300,
      onDelayS: 2,
      offGraceS: 10,
      control: 'manager',
      level: { brightnessPct: 100, colour: null },
    });
  });

  it('a user value beats the printer value, both ways', () => {
    const userOff: SettingValues = {
      printer: { luna: { lightAuto: 'on' } },
      user: { ann: { lightAuto: 'off' } },
    };
    expect(resolveLightSettings(userOff, { ...PRINTER, user: 'ann' }).auto).toBe(false);
    const userOn: SettingValues = {
      farm: { farm: { lightAuto: 'off' } },
      printer: { luna: { lightAuto: 'off' } },
      user: { ann: { lightAuto: 'on' } },
    };
    expect(resolveLightSettings(userOn, { ...PRINTER, user: 'ann' }).auto).toBe(true);
  });

  it('with no user the user level is skipped', () => {
    const values: SettingValues = {
      printer: { luna: { lightAuto: 'off', lightIdleMin: 30 } },
      user: { ann: { lightAuto: 'on', lightIdleMin: 1 } },
    };
    const resolved = resolveLightSettings(values, PRINTER);
    expect(resolved.auto).toBe(false);
    expect(resolved.idleLimitS).toBe(1800);
  });

  it('a person without a value of their own gets the printer value', () => {
    const values: SettingValues = { printer: { luna: { lightAuto: 'on' } } };
    expect(resolveLightSettings(values, { ...PRINTER, user: 'ann' }).auto).toBe(true);
  });

  it('idle 0 resolves to idleLimitS null', () => {
    const values: SettingValues = { farm: { farm: { lightIdleMin: 0 } } };
    expect(resolveLightSettings(values, PRINTER).idleLimitS).toBeNull();
  });

  it('white resolves to colour null, in any case, and another colour stays', () => {
    const white: SettingValues = { farm: { farm: { lightColour: '#FFFFFF' } } };
    expect(resolveLightSettings(white, PRINTER).level.colour).toBeNull();
    const amber: SettingValues = {
      farm: { farm: { lightColour: '#ffbf00', lightBrightnessPct: 40 } },
    };
    expect(resolveLightSettings(amber, PRINTER).level).toEqual({
      brightnessPct: 40,
      colour: '#ffbf00',
    });
  });

  it('takes the catalog values from the printer, its profile and its model in that order', () => {
    const values: SettingValues = {
      farm: { farm: { lightOnDelayS: 1, lightOffGraceS: 20 } },
      model: { 'cat-m': { lightOnDelayS: 3, lightOffGraceS: 30, lightControl: 'together' } },
      profile: { 'cat-p': { lightOnDelayS: 4 } },
      printer: { luna: { lightControl: 'enforced' } },
    };
    const resolved = resolveLightSettings(values, PRINTER);
    expect(resolved.onDelayS).toBe(4);
    expect(resolved.offGraceS).toBe(30);
    expect(resolved.control).toBe('enforced');
  });
  it('gives the same values as resolving each light setting alone, with and without a person', () => {
    const values: SettingValues = {
      farm: {
        farm: {
          lightAuto: 'off',
          lightIdleMin: 10,
          lightOnDelayS: 1,
          lightOffGraceS: 20,
          lightControl: 'together',
          lightBrightnessPct: 90,
          lightColour: '#ffffff',
        },
      },
      model: {
        'cat-m': {
          lightIdleMin: 15,
          lightOnDelayS: 3,
          lightBrightnessPct: 80,
          lightColour: '#ffaa00',
        },
      },
      profile: { 'cat-p': { lightOffGraceS: 40, lightControl: 'manager', lightBrightnessPct: 70 } },
      printer: { luna: { lightAuto: 'on', lightIdleMin: 0, lightControl: 'enforced' } },
      user: { whiskers: { lightAuto: 'off', lightIdleMin: 30 } },
    };
    for (const context of [PRINTER, { ...PRINTER, user: 'whiskers' }]) {
      const one = <K extends Parameters<typeof settingDefinition>[0]>(key: K) =>
        resolveSetting(settingDefinition(key), values, context).value;
      const idleMin = one('lightIdleMin');
      const colour = one('lightColour');
      expect(resolveLightSettings(values, context), JSON.stringify(context)).toEqual({
        auto: one('lightAuto') === 'on',
        idleLimitS: idleMin === 0 ? null : idleMin * 60,
        onDelayS: one('lightOnDelayS'),
        offGraceS: one('lightOffGraceS'),
        control: one('lightControl'),
        level: {
          brightnessPct: one('lightBrightnessPct'),
          colour: colour.toLowerCase() === '#ffffff' ? null : colour,
        },
      });
    }
    expect(resolveLightSettings(values, PRINTER)).toMatchObject({ auto: true, idleLimitS: null });
    expect(resolveLightSettings(values, { ...PRINTER, user: 'whiskers' })).toMatchObject({
      auto: false,
      idleLimitS: 1800,
      level: { brightnessPct: 70, colour: '#ffaa00' },
    });
  });
});

describe('tuningFor', () => {
  const settings = resolveLightSettings({}, PRINTER);

  it('is the settings when the light carries nothing', () => {
    expect(tuningFor(settings, {})).toEqual({
      onDelayS: 2,
      offGraceS: 10,
      control: 'manager',
      level: { brightnessPct: 100, colour: null },
    });
  });

  it('lets the light’s own values win key by key', () => {
    const own: Partial<LightTuning> = {
      onDelayS: 5,
      control: 'together',
      level: { brightnessPct: 30, colour: '#ffbf00' },
    };
    expect(tuningFor(settings, own)).toEqual({
      onDelayS: 5,
      offGraceS: 10,
      control: 'together',
      level: { brightnessPct: 30, colour: '#ffbf00' },
    });
  });

  it('keeps a delay of 0 that the light sets itself', () => {
    expect(tuningFor(settings, { onDelayS: 0 }).onDelayS).toBe(0);
  });
});
