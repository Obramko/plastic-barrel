import type { LightLogEvent, SettingValues } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { LightSettingValues, lightLogEntry } from './lights.ts';
import type { SettingsService } from './settings.ts';

const USER = '0b6e1f2a-7f3a-4c9d-8e21-5a6b7c8d9e0f';

function event(overrides: Partial<LightLogEvent> = {}): LightLogEvent {
  return {
    lightId: 'mittens:Head',
    printerIds: ['mittens'],
    action: 'on',
    level: { brightnessPct: 100, colour: null },
    reason: 'lease',
    holders: [{ kind: 'user', userId: USER }],
    ok: true,
    error: null,
    ...overrides,
  };
}

describe('a light command in the printer log', () => {
  it("a failed command keeps the device's message apart from the line", () => {
    expect(
      lightLogEntry('Head', event({ ok: false, error: 'whisker_lamp not found on this printer' })),
    ).toEqual({
      condition: 'light_command',
      subject: `Head on 100 % (lease; held by user ${USER}): failed`,
      message: 'whisker_lamp not found on this printer',
    });
  });

  it('a command that worked has no message', () => {
    const entry = lightLogEntry('Head', event());
    expect(entry.subject).toBe(`Head on 100 % (lease; held by user ${USER}): done`);
    expect(entry.message).toBeNull();
  });

  it('a failed command without an error says failed and has no message', () => {
    const entry = lightLogEntry('Head', event({ ok: false, error: null }));
    expect(entry.subject).toBe(`Head on 100 % (lease; held by user ${USER}): failed`);
    expect(entry.message).toBeNull();
  });

  it('nobody holding it reads as nobody', () => {
    const entry = lightLogEntry(
      'Head',
      event({ action: 'off', level: null, reason: 'idle', holders: [] }),
    );
    expect(entry.subject).toBe('Head off (idle; held by nobody): done');
  });
});

describe('the setting values light leases read', () => {
  /** Settings whose reads wait until the test lets them finish, and that count them. */
  function slowSettings() {
    let auto: 'on' | 'off' = 'on';
    let reads = 0;
    const waiting: (() => void)[] = [];
    const settings = {
      valuesFor: () => {
        reads += 1;
        const values: SettingValues = { farm: { farm: { lightAuto: auto } } };
        return new Promise<SettingValues>((resolve) => waiting.push(() => resolve(values)));
      },
      mine: async () => ({}),
    } as unknown as SettingsService;
    return {
      settings,
      reads: () => reads,
      setAuto: (value: 'on' | 'off') => {
        auto = value;
      },
      finishReads: () => {
        for (const finish of waiting.splice(0)) finish();
      },
    };
  }

  it('keeps the values of a context until forget', async () => {
    const slow = slowSettings();
    const values = new LightSettingValues(slow.settings);
    const first = values.read({ printer: 'mittens' });
    slow.finishReads();
    await first;
    await values.read({ printer: 'mittens' });
    expect(slow.reads()).toBe(1);
    values.forget();
    const again = values.read({ printer: 'mittens' });
    slow.finishReads();
    await again;
    expect(slow.reads()).toBe(2);
  });

  it('does not keep a read that started before forget', async () => {
    const slow = slowSettings();
    const values = new LightSettingValues(slow.settings);
    const early = values.read({ printer: 'mittens' });
    slow.setAuto('off');
    values.forget();
    slow.finishReads();
    await early;
    const next = values.read({ printer: 'mittens' });
    slow.finishReads();
    expect((await next).farm?.farm?.lightAuto).toBe('off');
  });
});
