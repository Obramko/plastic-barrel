import { describe, expect, it } from 'vitest';
import { type EndPlate, roughEnds } from './queue-end.ts';
import type { Queue, QueueRow } from './queues.ts';

const HANDLE = 'wand-handle';
const BASE = 'post-base';
const H = 3600;
const day = (d: number, time: string) =>
  new Date(`2026-11-${String(d).padStart(2, '0')}T${time}:00Z`);

const PLATES = new Map<string, EndPlate>([
  [
    'handles-x10',
    {
      id: 'handles-x10',
      profileId: 'tabby',
      requiredTags: [],
      versionId: 'v',
      printS: 4 * H,
      yields: { [HANDLE]: 10 },
    },
  ],
  [
    'post-base',
    {
      id: 'post-base',
      profileId: 'tabby',
      requiredTags: [],
      versionId: 'v',
      printS: 14 * H,
      yields: { [BASE]: 1 },
    },
  ],
]);

function row(
  plateId: string,
  part: string,
  left: number,
  change: Partial<QueueRow> = {},
): QueueRow {
  return {
    id: `${plateId}-${left}`,
    queueId: 'q',
    orderId: null,
    group: 1,
    position: 0,
    plateIds: [plateId],
    targets: { [part]: left },
    rules: {},
    progress: { [part]: { target: left, made: 0, printing: 0, left } },
    done: false,
    ...change,
  };
}

function queue(id: string, ends: Queue['ends'], rows: QueueRow[]): Queue {
  return {
    id,
    owner: { kind: 'location', id: 'cat-room' },
    preset: null,
    name: id,
    position: 1,
    ends,
    spoolLasts: false,
    rows,
  };
}

/** People from 09:00 to 18:00 every day from Monday 23 November on. */
const presence = Array.from({ length: 14 }, (_, index) => ({
  from: day(23 + index, '09:00'),
  to: day(23 + index, '18:00'),
}));

describe('roughEnds', () => {
  it('a day queue takes presence hours over its fitting printers and the share they print', () => {
    // 150 handles: 15 plates of 4 h, 60 h; on 3 printers that print 50 % of the time, 40 h of presence.
    const ends = roughEnds({
      now: day(23, '10:00'),
      queues: [queue('day', 'here', [row('handles-x10', HANDLE, 150)])],
      plates: PLATES,
      orders: new Map(),
      printersFor: () => 3,
      presence,
      busyShare: 0.5,
    });
    // 8 h left on Monday, then 9 h a day: Tue 17, Wed 26, Thu 35, Fri 5 h more.
    expect(ends.get('day')).toEqual({ at: day(27, '14:00'), printS: 60 * H, plates: 15 });
  });

  it('a night queue takes one plate per fitting printer per night', () => {
    const ends = roughEnds({
      now: day(23, '10:00'),
      queues: [queue('night', 'away', [row('post-base', BASE, 5)])],
      plates: PLATES,
      orders: new Map(),
      printersFor: () => 2,
      presence,
      busyShare: 1,
    });
    expect(ends.get('night')).toEqual({
      at: day(26, '09:00'),
      printS: 70 * H,
      plates: 5,
      nights: 3,
    });
  });

  it('queues before take the time first; a paused order and an empty queue add nothing', () => {
    const ends = roughEnds({
      now: day(23, '10:00'),
      queues: [
        queue('first', 'here', [row('handles-x10', HANDLE, 20)]),
        queue('second', 'here', [
          row('handles-x10', HANDLE, 20),
          row('handles-x10', HANDLE, 500, { orderId: 'cafe' }),
        ]),
        queue('rest', 'any', []),
      ],
      plates: PLATES,
      orders: new Map([['cafe', 'paused']]),
      printersFor: () => 1,
      presence,
      busyShare: 1,
    });
    expect(ends.get('first')?.at).toEqual(day(23, '18:00'));
    expect(ends.get('second')).toEqual({ at: day(24, '17:00'), printS: 8 * H, plates: 2 });
    expect(ends.get('rest')).toEqual({ at: null, printS: 0, plates: 0 });
  });

  it('is null beyond the presence it knows', () => {
    const ends = roughEnds({
      now: day(23, '10:00'),
      queues: [queue('day', 'here', [row('handles-x10', HANDLE, 10_000)])],
      plates: PLATES,
      orders: new Map(),
      printersFor: () => 1,
      presence,
      busyShare: 1,
    });
    expect(ends.get('day')?.at).toBeNull();
  });
});
