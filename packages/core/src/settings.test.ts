import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  effectiveSettings,
  isValidSetting,
  readSettings,
  SETTING_KEYS,
  SETTINGS,
  USER_SETTING_KEYS,
} from './settings.ts';

describe('settings registry', () => {
  it('has a valid default for every setting', () => {
    for (const key of SETTING_KEYS) {
      expect(isValidSetting(key, DEFAULT_SETTINGS[key]), key).toBe(true);
    }
    expect(DEFAULT_SETTINGS).toEqual({
      language: 'en',
      timeZone: 'UTC',
      visitToleranceMin: 20,
      visitIntervalMin: 0,
      visitIdleAllowance: 0,
      telegramGroupS: 30,
      hostTemperatureLimitC: 80,
      mcuTemperatureLimitC: 80,
    });
  });

  it('keeps the health limits for the farm and within sensible temperatures', () => {
    expect(SETTINGS.hostTemperatureLimitC.scopes).toEqual(['farm']);
    expect(SETTINGS.mcuTemperatureLimitC.scopes).toEqual(['farm']);
    expect(isValidSetting('hostTemperatureLimitC', 39)).toBe(false);
    expect(isValidSetting('mcuTemperatureLimitC', 150)).toBe(true);
  });

  it('lets a person override everything but the Telegram grouping window', () => {
    expect(USER_SETTING_KEYS).toEqual([
      'language',
      'timeZone',
      'visitToleranceMin',
      'visitIntervalMin',
      'visitIdleAllowance',
    ]);
    expect(SETTINGS.telegramGroupS.scopes).toEqual(['farm']);
  });

  it('accepts every time zone the runtime knows, aliases included', () => {
    for (const zone of ['Asia/Kolkata', 'Asia/Calcutta', 'UTC', 'America/New_York']) {
      expect(isValidSetting('timeZone', zone)).toBe(true);
    }
    expect(isValidSetting('timeZone', 'Mars/Olympus')).toBe(false);
    expect(isValidSetting('timeZone', '')).toBe(false);
  });

  it('refuses names that are not an IANA area and place, except UTC', () => {
    // Runtimes accept offsets and a few legacy names, but none of them follows daylight saving the
    // way a place does, and some browsers do not know offsets at all.
    for (const zone of ['+05:30', '-08:00', '+0530', 'EST5EDT', 'Zulu', 'GMT']) {
      expect(isValidSetting('timeZone', zone)).toBe(false);
    }
    expect(isValidSetting('timeZone', 'Etc/GMT-14')).toBe(true);
    expect(isValidSetting('timeZone', 'America/Argentina/Cordoba')).toBe(true);
  });

  it('checks values against their type and bounds', () => {
    expect(isValidSetting('language', 'uk')).toBe(true);
    expect(isValidSetting('language', 'de')).toBe(false);
    expect(isValidSetting('timeZone', 'Europe/Paris')).toBe(true);
    expect(isValidSetting('timeZone', 'Catland/Purrville')).toBe(false);
    expect(isValidSetting('timeZone', 42)).toBe(false);
    expect(isValidSetting('visitToleranceMin', 240)).toBe(true);
    expect(isValidSetting('visitToleranceMin', 241)).toBe(false);
    expect(isValidSetting('visitToleranceMin', -1)).toBe(false);
    expect(isValidSetting('visitToleranceMin', 7.5)).toBe(false);
    expect(isValidSetting('visitToleranceMin', '20')).toBe(false);
    expect(isValidSetting('visitIntervalMin', 720)).toBe(true);
    expect(isValidSetting('visitIntervalMin', 721)).toBe(false);
    expect(isValidSetting('visitIdleAllowance', 100)).toBe(true);
    expect(isValidSetting('visitIdleAllowance', 101)).toBe(false);
    expect(isValidSetting('visitIdleAllowance', -1)).toBe(false);
    expect(isValidSetting('telegramGroupS', 600)).toBe(true);
    expect(isValidSetting('telegramGroupS', 601)).toBe(false);
  });
});

describe('readSettings', () => {
  it('drops unknown keys, invalid values and keys outside the scope', () => {
    const stored = {
      language: 'uk',
      visitToleranceMin: 999,
      catnipLevel: 11,
      telegramGroupS: 45,
    };
    expect(readSettings(stored, 'farm')).toEqual({ language: 'uk', telegramGroupS: 45 });
    expect(readSettings(stored, 'user')).toEqual({ language: 'uk' });
  });
});

describe('effectiveSettings', () => {
  it('takes a personal override over the farm value over the default', () => {
    expect(
      effectiveSettings({ language: 'uk', visitToleranceMin: 30 }, { visitToleranceMin: 10 }),
    ).toEqual({ ...DEFAULT_SETTINGS, language: 'uk', visitToleranceMin: 10 });
  });

  it('ignores a personal value for a farm-only setting', () => {
    expect(effectiveSettings({}, { telegramGroupS: 5 }).telegramGroupS).toBe(30);
  });
});
