import { describe, expect, it } from 'vitest';
import {
  clearingRangeInverted,
  DEFAULT_SETTINGS,
  DISPLAY_STYLES,
  effectiveSettings,
  isValidSetting,
  NO_OVERRIDES,
  PRINTER_SETTING_KEYS,
  readSettings,
  resolvePrinterSettings,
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
      clearMinS: 15,
      clearMaxS: 90,
      telegramGroupS: 30,
      hostTemperatureLimitC: 80,
      mcuTemperatureLimitC: 80,
      onMyWayTimeoutMin: 30,
      configBackupIntervalH: 24,
      configBackupKeepVersions: 50,
      coolingMin: 0,
      offlineNotifyMin: 5,
      displayStyleComputer: 'cards',
      displayPlacesComputer: 'all',
      displaySortComputer: 'name:asc',
      displayStylePhone: 'cards',
      displayPlacesPhone: 'none',
      displaySortPhone: 'name:asc',
      attentionGroupOrder: ['check', 'clear', 'load_filament', 'paused', 'overrun'],
      animations: 'on',
      tabBadge: 'on',
    });
  });

  it('keeps the configuration backup schedule and history for the farm', () => {
    expect(SETTINGS.configBackupIntervalH.scopes).toEqual(['farm']);
    expect(SETTINGS.configBackupKeepVersions.scopes).toEqual(['farm']);
    expect(isValidSetting('configBackupIntervalH', 0)).toBe(false);
    expect(isValidSetting('configBackupIntervalH', 1)).toBe(true);
    expect(isValidSetting('configBackupIntervalH', 168)).toBe(true);
    expect(isValidSetting('configBackupIntervalH', 169)).toBe(false);
    expect(isValidSetting('configBackupKeepVersions', 0)).toBe(false);
    expect(isValidSetting('configBackupKeepVersions', 1000)).toBe(true);
    expect(isValidSetting('configBackupKeepVersions', 1001)).toBe(false);
  });

  it('keeps the cooling time off by default and at most 2 hours', () => {
    expect(isValidSetting('coolingMin', -1)).toBe(false);
    expect(isValidSetting('coolingMin', 0)).toBe(true);
    expect(isValidSetting('coolingMin', 120)).toBe(true);
    expect(isValidSetting('coolingMin', 121)).toBe(false);
    expect(isValidSetting('offlineNotifyMin', 0)).toBe(true);
    expect(isValidSetting('offlineNotifyMin', 240)).toBe(true);
    expect(isValidSetting('offlineNotifyMin', 241)).toBe(false);
  });

  it('keeps the on-my-way timeout for the farm, from 5 minutes to 4 hours', () => {
    expect(SETTINGS.onMyWayTimeoutMin.scopes).toEqual(['farm']);
    expect(isValidSetting('onMyWayTimeoutMin', 4)).toBe(false);
    expect(isValidSetting('onMyWayTimeoutMin', 5)).toBe(true);
    expect(isValidSetting('onMyWayTimeoutMin', 240)).toBe(true);
    expect(isValidSetting('onMyWayTimeoutMin', 241)).toBe(false);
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
      'clearMinS',
      'clearMaxS',
      'displayStyleComputer',
      'displayPlacesComputer',
      'displaySortComputer',
      'displayStylePhone',
      'displayPlacesPhone',
      'displaySortPhone',
      'attentionGroupOrder',
      'animations',
      'tabBadge',
    ]);
    expect(SETTINGS.telegramGroupS.scopes).toEqual(['farm']);
  });

  it('turns the logo animation on or off for the farm and for each person, on by default (spec 11)', () => {
    expect(SETTINGS.animations.scopes).toEqual(['farm', 'user']);
    expect(SETTINGS.animations.type).toEqual({ kind: 'choice', values: ['on', 'off'] });
    expect(DEFAULT_SETTINGS.animations).toBe('on');
    expect(isValidSetting('animations', 'on')).toBe(true);
    expect(isValidSetting('animations', 'off')).toBe(true);
    expect(isValidSetting('animations', 'auto')).toBe(false);
    expect(isValidSetting('animations', true)).toBe(false);
    expect(isValidSetting('animations', null)).toBe(false);
  });

  it('shows a badge on the tab icon, for the farm and for each person, on by default', () => {
    expect(SETTINGS.tabBadge.scopes).toEqual(['farm', 'user']);
    expect(SETTINGS.tabBadge.type).toEqual({ kind: 'choice', values: ['on', 'off'] });
    expect(DEFAULT_SETTINGS.tabBadge).toBe('on');
    expect(isValidSetting('tabBadge', 'on')).toBe(true);
    expect(isValidSetting('tabBadge', 'off')).toBe(true);
    expect(isValidSetting('tabBadge', 'auto')).toBe(false);
    expect(isValidSetting('tabBadge', true)).toBe(false);
    expect(isValidSetting('tabBadge', null)).toBe(false);
  });

  it('lets a printer model and a printer override exactly the cooling and offline times', () => {
    expect(PRINTER_SETTING_KEYS).toEqual(['coolingMin', 'offlineNotifyMin']);
    expect(SETTINGS.coolingMin.scopes).toEqual(['farm', 'model', 'printer']);
    expect(SETTINGS.offlineNotifyMin.scopes).toEqual(['farm', 'model', 'printer']);
    for (const key of SETTING_KEYS) {
      if (PRINTER_SETTING_KEYS.includes(key as never)) continue;
      expect(SETTINGS[key].scopes, key).not.toContain('model');
      expect(SETTINGS[key].scopes, key).not.toContain('printer');
    }
  });

  it('keeps the person and the printer apart: no setting has both levels', () => {
    for (const key of SETTING_KEYS) {
      const scopes = SETTINGS[key].scopes;
      expect(scopes.includes('user') && scopes.includes('printer'), key).toBe(false);
    }
  });

  it('sets how the farm page shows printers for a computer and a phone, farm and person', () => {
    for (const key of [
      'displayStyleComputer',
      'displayStylePhone',
      'displayPlacesComputer',
      'displayPlacesPhone',
    ] as const) {
      expect(SETTINGS[key].scopes, key).toEqual(['farm', 'user']);
    }
    for (const style of DISPLAY_STYLES) {
      expect(isValidSetting('displayStyleComputer', style)).toBe(true);
    }
    expect(DISPLAY_STYLES).toEqual(['cards', 'large', 'small', 'tablePlaces', 'table']);
    expect(isValidSetting('displayStylePhone', 'tiles')).toBe(false);
    expect(isValidSetting('displayPlacesPhone', 'first')).toBe(true);
    expect(isValidSetting('displayPlacesPhone', 'some')).toBe(false);
  });

  it('keeps the sort of the one table for each person only, column and direction', () => {
    expect(SETTINGS.displaySortComputer.scopes).toEqual(['user']);
    expect(SETTINGS.displaySortPhone.scopes).toEqual(['user']);
    expect(isValidSetting('displaySortComputer', 'state:desc')).toBe(true);
    expect(isValidSetting('displaySortComputer', 'file:asc')).toBe(true);
    expect(isValidSetting('displaySortComputer', 'cell:asc')).toBe(false);
    expect(isValidSetting('displaySortComputer', 'name')).toBe(false);
  });

  it('takes the order of the Needs you groups as every group exactly once', () => {
    expect(SETTINGS.attentionGroupOrder.scopes).toEqual(['farm', 'user']);
    expect(
      isValidSetting('attentionGroupOrder', [
        'overrun',
        'paused',
        'load_filament',
        'clear',
        'check',
      ]),
    ).toBe(true);
    expect(
      isValidSetting('attentionGroupOrder', ['check', 'clear', 'load_filament', 'paused']),
    ).toBe(false);
    expect(
      isValidSetting('attentionGroupOrder', [
        'check',
        'check',
        'load_filament',
        'paused',
        'overrun',
      ]),
    ).toBe(false);
    expect(
      isValidSetting('attentionGroupOrder', ['check', 'clear', 'load_filament', 'paused', 'naps']),
    ).toBe(false);
    expect(isValidSetting('attentionGroupOrder', 'check')).toBe(false);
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
    expect(isValidSetting('clearMinS', 0)).toBe(true);
    expect(isValidSetting('clearMinS', 600)).toBe(true);
    expect(isValidSetting('clearMinS', 601)).toBe(false);
    expect(isValidSetting('clearMaxS', 1800)).toBe(true);
    expect(isValidSetting('clearMaxS', 1801)).toBe(false);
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

  it('keeps a setting a person alone may hold out of the farm layer', () => {
    const stored = { displaySortPhone: 'state:asc', displayStylePhone: 'small' };
    expect(readSettings(stored, 'farm')).toEqual({ displayStylePhone: 'small' });
    expect(readSettings(stored, 'user')).toEqual(stored);
  });

  it('reads a printer model’s or a printer’s layer with only the settings they may override', () => {
    const stored = { coolingMin: 10, offlineNotifyMin: 999, language: 'uk' };
    expect(readSettings(stored, 'model')).toEqual({ coolingMin: 10 });
    expect(readSettings(stored, 'printer')).toEqual({ coolingMin: 10 });
  });
});

describe('resolvePrinterSettings', () => {
  it('takes the farm value, or the default, when nothing overrides it', () => {
    expect(resolvePrinterSettings({ coolingMin: 15 }, NO_OVERRIDES)).toEqual({
      coolingMin: { value: 15, from: 'farm' },
      offlineNotifyMin: { value: 5, from: 'farm' },
    });
  });

  it('takes the model’s value over the farm’s, and the printer’s over both', () => {
    const farm = { coolingMin: 15, offlineNotifyMin: 10 };
    expect(
      resolvePrinterSettings(farm, { model: { coolingMin: 30, offlineNotifyMin: 2 }, printer: {} }),
    ).toEqual({
      coolingMin: { value: 30, from: 'model' },
      offlineNotifyMin: { value: 2, from: 'model' },
    });
    expect(
      resolvePrinterSettings(farm, { model: { coolingMin: 30 }, printer: { coolingMin: 0 } }),
    ).toEqual({
      coolingMin: { value: 0, from: 'printer' },
      offlineNotifyMin: { value: 10, from: 'farm' },
    });
  });

  it('ignores an override of a setting the level may not hold', () => {
    const overrides = {
      model: { visitToleranceMin: 5 },
      printer: { telegramGroupS: 1 },
    } as unknown as Parameters<typeof resolvePrinterSettings>[1];
    expect(resolvePrinterSettings({}, overrides).coolingMin).toEqual({ value: 0, from: 'farm' });
  });
});

describe('effectiveSettings', () => {
  it('takes a personal override over the farm value over the default', () => {
    expect(
      effectiveSettings({ language: 'uk', visitToleranceMin: 30 }, { visitToleranceMin: 10 }),
    ).toEqual({ ...DEFAULT_SETTINGS, language: 'uk', visitToleranceMin: 10 });
  });

  it('takes the default for a setting only a person holds when they have none', () => {
    expect(effectiveSettings({}, {}).displaySortComputer).toBe('name:asc');
    expect(effectiveSettings({}, { displaySortComputer: 'ends:desc' }).displaySortComputer).toBe(
      'ends:desc',
    );
  });

  it('ignores a personal value for a farm-only setting', () => {
    expect(effectiveSettings({}, { telegramGroupS: 5 }).telegramGroupS).toBe(30);
  });
});

describe('the clearing time range', () => {
  it('lets a person’s own shortest time raise a lower farm maximum', () => {
    // Set while the farm allowed 180 seconds; the farm later lowered its maximum to 60.
    const settings = effectiveSettings({ clearMaxS: 60 }, { clearMinS: 120 });
    expect(settings.clearMinS).toBe(120);
    expect(settings.clearMaxS).toBe(120);
  });

  it('lets a person’s own longest time lower a higher farm minimum', () => {
    const settings = effectiveSettings({ clearMinS: 45 }, { clearMaxS: 30 });
    expect(settings.clearMinS).toBe(30);
    expect(settings.clearMaxS).toBe(30);
  });

  it('keeps the shortest time when a single layer holds an inverted range', () => {
    expect(effectiveSettings({ clearMinS: 100, clearMaxS: 50 }, {})).toMatchObject({
      clearMinS: 100,
      clearMaxS: 100,
    });
  });

  it('leaves a range that holds alone', () => {
    expect(effectiveSettings({ clearMinS: 20 }, { clearMaxS: 40 })).toMatchObject({
      clearMinS: 20,
      clearMaxS: 40,
    });
  });

  it('finds an inverted range in the values a change would leave, before any resolution', () => {
    expect(clearingRangeInverted({ clearMinS: 120 }, {})).toBe(true);
    expect(clearingRangeInverted({ clearMinS: 90 }, {})).toBe(false);
    expect(clearingRangeInverted({ clearMaxS: 60 }, { clearMinS: 120 })).toBe(true);
    expect(clearingRangeInverted({ clearMaxS: 60 }, { clearMinS: 120, clearMaxS: 150 })).toBe(
      false,
    );
    expect(clearingRangeInverted({}, { clearMaxS: 10 })).toBe(true);
  });
});
