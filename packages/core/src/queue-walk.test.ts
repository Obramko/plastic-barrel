import { describe, expect, it } from 'vitest';
import { fromLegacy } from './queue-conditions.ts';
import { presenceEndOf, walkOrder } from './queue-walk.ts';
import type { Queue, QueueEnds, QueueRow } from './queues.ts';

const at = (time: string) => new Date(`2026-11-24T${time}:00Z`);

function queue(
  id: string,
  preset: Queue['preset'],
  ends: QueueEnds,
  rows: QueueRow[],
  owner: Queue['owner'] = { kind: 'location', id: 'cat-room' },
  position = 0,
): Queue {
  return {
    id,
    owner,
    preset,
    name: null,
    position,
    conditions: fromLegacy({ ends, spoolLasts: false }),
    teams: [],
    colour: 'series-2',
    schedulerId: 'player',
    rows: rows.map((r) => ({ ...r, queueId: id })),
  };
}

describe('walkOrder', () => {
  const ownManual = queue('own-manual', 'manual', 'any', [], { kind: 'printer', id: 'mittens' });
  const ownLong = queue('long', null, 'away', [], { kind: 'printer', id: 'mittens' }, 1);
  const manual = queue('manual', 'manual', 'any', []);
  const day = queue('day', 'day', 'here', [], undefined, 1);
  const night = queue('night', 'night', 'away', [], undefined, 2);

  it('walks own Manual, the location’s Manual, own queues, then the location’s', () => {
    expect(walkOrder([ownManual, ownLong], [manual, day, night], false).map((q) => q.id)).toEqual([
      'own-manual',
      'manual',
      'long',
      'day',
      'night',
    ]);
  });

  it('with only its own queues leaves the location out', () => {
    expect(walkOrder([ownManual, ownLong], [manual, day], true).map((q) => q.id)).toEqual([
      'own-manual',
      'long',
    ]);
  });
});

describe('presenceEndOf', () => {
  const dayEnd = new Date('2026-11-25T00:00:00Z');

  it('carries over a lunch break but not over the night', () => {
    const windows = [
      { from: at('09:00'), to: at('13:00') },
      { from: at('14:00'), to: at('18:30') },
      { from: new Date('2026-11-25T09:00:00Z'), to: new Date('2026-11-25T18:00:00Z') },
    ];
    expect(presenceEndOf(windows, at('10:00'), dayEnd)).toEqual(at('18:30'));
  });

  it('is null when nobody comes for the rest of the day', () => {
    const windows = [{ from: at('09:00'), to: at('18:30') }];
    expect(presenceEndOf(windows, at('22:00'), dayEnd)).toBeNull();
  });
});
