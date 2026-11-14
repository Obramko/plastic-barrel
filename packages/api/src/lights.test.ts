import type { LightLogEvent } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { lightLogEntry } from './lights.ts';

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
