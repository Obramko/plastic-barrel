import { describe, expect, it } from 'vitest';
import {
  nextRow,
  presenceEndOf,
  type WalkInput,
  type WalkPlate,
  type WalkPrinter,
  walkOrder,
} from './queue-walk.ts';
import type { Queue, QueueRow } from './queues.ts';

const TABBY = 'tabby-250';
const KITTEN = 'kitten-180';
const HANDLE = 'wand-handle';
const BASE = 'post-base';
const at = (time: string) => new Date(`2026-11-24T${time}:00Z`);
const H = 3600;

function plate(id: string, profileId: string, hours: number): WalkPlate {
  return { id, profileId, requiredTags: [], versionId: `${id}-v1`, printS: hours * H };
}

const PLATES = new Map(
  [
    plate('handles-x10', TABBY, 4),
    plate('handles-x8', KITTEN, 3.5),
    plate('post-base', TABBY, 14),
    plate('caps-x4', TABBY, 1.5),
  ].map((p) => [p.id, p]),
);

function row(id: string, plateIds: string[], group = 1, change: Partial<QueueRow> = {}): QueueRow {
  const part = plateIds[0] === 'post-base' ? BASE : HANDLE;
  return {
    id,
    queueId: 'q',
    orderId: null,
    group,
    position: 0,
    plateIds,
    targets: { [part]: 20 },
    rules: {},
    progress: { [part]: { target: 20, made: 0, printing: 0, left: 20 } },
    done: false,
    ...change,
  };
}

function queue(
  id: string,
  preset: Queue['preset'],
  ends: Queue['ends'],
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
    ends,
    spoolLasts: false,
    rows: rows.map((r) => ({ ...r, queueId: id })),
  };
}

const mittens = (change: Partial<WalkPrinter> = {}): WalkPrinter => ({
  profileId: TABBY,
  tags: [],
  takes: () => true,
  spoolLasts: () => true,
  ...change,
});

function input(queues: Queue[], change: Partial<WalkInput> = {}): WalkInput {
  return {
    now: at('10:00'),
    printer: mittens(),
    queues,
    plates: PLATES,
    orders: new Map([
      ['shelter', 'active'],
      ['cafe', 'paused'],
    ]),
    presenceEnd: at('18:30'),
    ...change,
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

describe('nextRow', () => {
  it('takes the location’s Manual row before Day', () => {
    const found = nextRow(
      input([
        queue('own', 'manual', 'any', [], { kind: 'printer', id: 'mittens' }),
        queue('manual', 'manual', 'any', [row('caps', ['caps-x4'])]),
        queue('day', 'day', 'here', [row('handles', ['handles-x10'])]),
      ]),
    );
    expect(found.next).toMatchObject({ queueId: 'manual', rowId: 'caps', plateId: 'caps-x4' });
    expect(found.passedOver).toEqual([{ queueId: 'own', why: 'empty' }]);
  });

  it('at 17:30 Day passes nothing long, so the night plate goes', () => {
    const queues = [
      queue('day', 'day', 'here', [row('handles', ['handles-x10'])]),
      queue('night', 'night', 'away', [row('base', ['post-base'])]),
    ];
    const morning = nextRow(input(queues));
    expect(morning.next?.queueId).toBe('day');
    const evening = nextRow(input(queues, { now: at('17:30') }));
    expect(evening.next).toMatchObject({ queueId: 'night', plateId: 'post-base' });
    expect(evening.next?.endsAt).toEqual(new Date('2026-11-25T07:30:00Z'));
    expect(evening.passedOver).toEqual([{ queueId: 'day', why: 'conditions' }]);
  });

  it('a row for both profiles gives a Kitten 180 its own variant', () => {
    const found = nextRow(
      input([queue('day', 'day', 'here', [row('handles', ['handles-x10', 'handles-x8'])])], {
        printer: mittens({ profileId: KITTEN }),
      }),
    );
    expect(found.next?.plateId).toBe('handles-x8');
  });

  it('skips the rows of a paused order and of a row that needs nothing', () => {
    const found = nextRow(
      input([
        queue('day', 'day', 'here', [
          row('paused', ['handles-x10'], 1, { orderId: 'cafe' }),
          row('made', ['handles-x10'], 2, {
            progress: { [HANDLE]: { target: 20, made: 14, printing: 6, left: 0 } },
          }),
          row('open', ['handles-x10'], 3, { orderId: 'shelter' }),
        ]),
      ]),
    );
    expect(found.next?.rowId).toBe('open');
  });

  it('says a queue does not fit when the loaded spool takes none of its rows', () => {
    const found = nextRow(
      input([queue('day', 'day', 'here', [row('blue', ['handles-x10'])])], {
        printer: mittens({ takes: () => false }),
      }),
    );
    expect(found.next).toBeNull();
    expect(found.passedOver).toEqual([{ queueId: 'day', why: 'no_fit' }]);
  });

  it('a group before a later group, even when the later one would end sooner', () => {
    const found = nextRow(
      input([
        queue('day', 'day', 'here', [
          row('later', ['caps-x4'], 2),
          row('first', ['handles-x10'], 1),
        ]),
      ]),
    );
    expect(found.next?.rowId).toBe('first');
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
