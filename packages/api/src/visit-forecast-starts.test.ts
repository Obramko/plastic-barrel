import type { SchedulerInput, SchedulerPrinterState } from '@plastic-barrel/core';
import { playerFixtures as cats } from '@plastic-barrel/core/testing';
import { describe, expect, it } from 'vitest';
import type { PlayerSnapshot } from './player-input.ts';
import { withPlayerStartsNow } from './visit-forecast-starts.ts';

const VALUES = {
  toleranceS: 20 * 60,
  intervalS: 0,
  idleAllowance: 0,
  clearMinS: 0,
  clearMaxS: 0,
  spoolChangeMaxS: 0,
};
const whiskers = cats.printer('Whiskers', { queueIds: ['Day'] });
const day = cats.queue('Day', [cats.row('Day', ['Wand handles x6'], 60)], { ends: 'here' });
const now = cats.at('09:00');

/** The cat room at 09:00 with Whiskers in auto, in the given state. */
function farm(state: SchedulerPrinterState) {
  const snapshot: PlayerSnapshot = {
    input: cats.input(now, [whiskers], [day]),
    auto: [whiskers],
    busy: new Map(),
    waiting: new Map(),
    visitValues: { farmValues: VALUES, people: {}, lastVisitAt: {} },
  };
  const input = {
    now,
    printers: [{ id: 'whiskers', locationId: cats.LOCATION, state }],
    presence: [{ locationId: cats.LOCATION, userId: null, from: cats.at('08:00'), to: now }].concat(
      [{ locationId: cats.LOCATION, userId: null, from: now, to: cats.at('18:00') }],
    ),
    farmValues: VALUES,
    people: {},
    lastVisitAt: {},
  } as unknown as SchedulerInput;
  return { snapshot, input };
}

function visits(state: SchedulerPrinterState, ready: Parameters<typeof withPlayerStartsNow>[2]) {
  const { snapshot, input } = farm(state);
  const [location] = withPlayerStartsNow(
    { snapshot: () => snapshot, mode: () => 'auto' },
    input,
    ready,
    [{ locationId: cats.LOCATION, visits: [] }],
  );
  return location?.visits ?? [];
}

describe('the visit forecast with starts after a person has been', () => {
  it('a print paused for a spool: the spool change, then the plate it finishes, then the next', () => {
    const played = visits(
      {
        kind: 'busy',
        endsAt: cats.at('10:00'),
        plateId: null,
        parts: [],
        paused: true,
        needsSpool: true,
      },
      new Map([[cats.LOCATION, [{ id: 'whiskers', action: 'spool_change', readyAt: now }]]]),
    );
    expect(played.slice(0, 2).map((visit) => [visit.at, visit.printers[0]?.action])).toEqual([
      [now, 'spool_change'],
      [cats.at('10:00'), 'clear'],
    ]);
    expect(played[1]?.printers[0]?.likelyNext?.plateId).toBe('Wand handles x6');
  });

  it('a printer that needs a check takes its first plate after the check', () => {
    const played = visits(
      { kind: 'unavailable', reason: 'needs_check', readyAt: cats.at('09:10') },
      new Map([[cats.LOCATION, [{ id: 'whiskers', action: 'check', readyAt: cats.at('09:10') }]]]),
    );
    expect(played[0]?.at).toEqual(cats.at('09:10'));
    expect(played[0]?.printers[0]?.likelyNext?.plateId).toBe('Wand handles x6');
  });
});
