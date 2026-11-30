import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, resolveSettings } from './settings.ts';

describe('resolveSettings', () => {
  it('takes the defaults, then the preset, then what the command line gives', () => {
    const settings = resolveSettings(
      { minutes: 15, printers: 60, darkAtMin: 6, caps: { server: { cpus: 2, memory: '4G' } } },
      { minutes: '5', 'phone-at-min': ['2'] },
    );
    expect(settings).toEqual({
      ...DEFAULT_SETTINGS,
      minutes: 5,
      printers: 60,
      darkAtMin: 6,
      phoneAtMin: [2],
      caps: { ...DEFAULT_SETTINGS.caps, server: { cpus: 2, memory: '4G' } },
    });
  });

  it('keeps the preset mix and refuses a key it does not know', () => {
    const mix = { printing: 0.5, paused: 0.1, fault: 0, offline: 0, troubled: 0 };
    expect(resolveSettings({ mix }, {}).mix).toEqual(mix);
    expect(() => resolveSettings({ printerz: 60 } as never, {})).toThrow('printerz');
  });
});
