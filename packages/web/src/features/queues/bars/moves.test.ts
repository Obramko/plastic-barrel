import { describe, expect, it } from 'vitest';
import type { Queue } from '../queries.ts';
import { dropMove, earlierMove, laterMove, undoMove } from './moves.ts';

/** A queue of rows given as [id, group]; positions follow the order within a group. */
function queue(id: string, rows: Array<[string, number]>): Queue {
  const seen = new Map<number, number>();
  return {
    id,
    owner: { kind: 'location', id: 'cat-room' },
    preset: null,
    name: id,
    position: 1,
    conditions: { type: 'group', op: 'and', not: false, children: [] },
    colour: 'series-2',
    teams: [],
    schedulerId: 'player',
    rows: rows.map(([rowId, group]) => {
      const position = seen.get(group) ?? 0;
      seen.set(group, position + 1);
      return {
        id: rowId,
        queueId: id,
        orderId: null,
        group,
        position,
        plateIds: [],
        targets: {},
        rules: {},
        progress: {},
        done: false,
      };
    }),
  } as Queue;
}

const night = () =>
  queue('night', [
    ['post', 1],
    ['wand', 2],
  ]);
const day = () => queue('day', [['clips', 1]]);

describe('moving rows from the time bars', () => {
  it('drops Wand handle on Scratching post base: Wand handle goes in front, newAt 1', () => {
    expect(dropMove([night(), day()], 'wand', 'post')).toEqual({
      rowId: 'wand',
      place: { group: { newAt: 1 } },
    });
  });

  it('a row in a group of three leaves it and goes in front of the target', () => {
    const queues = [
      queue('night', [
        ['post', 1],
        ['wand', 2],
        ['mouse', 2],
        ['tail', 2],
      ]),
    ];
    expect(dropMove(queues, 'mouse', 'post')).toEqual({
      rowId: 'mouse',
      place: { group: { newAt: 1 } },
    });
    expect(dropMove(queues, 'mouse', 'wand')).toEqual({
      rowId: 'mouse',
      place: { group: { newAt: 2 } },
    });
  });

  it('a drop on a plate of another queue is refused', () => {
    expect(dropMove([night(), day()], 'wand', 'clips')).toEqual({ refused: 'other_queue' });
  });

  it('a drop on its own row, or right behind where it stands, moves nothing', () => {
    expect(dropMove([night()], 'wand', 'wand')).toBeNull();
    expect(dropMove([night()], 'post', 'wand')).toBeNull();
  });

  it('the first row has no earlier and the last no later', () => {
    expect(earlierMove([night()], 'post')).toBeNull();
    expect(laterMove([night()], 'wand')).toBeNull();
  });

  it('earlier puts a row in front of the group before it; later behind the group after it', () => {
    const queues = [
      queue('night', [
        ['post', 1],
        ['wand', 2],
        ['mouse', 3],
      ]),
    ];
    expect(earlierMove(queues, 'wand')).toEqual({ rowId: 'wand', place: { group: { newAt: 1 } } });
    expect(laterMove(queues, 'wand')).toEqual({ rowId: 'wand', place: { group: { newAt: 4 } } });
  });

  it('a row that shares its group moves out of it, in front or behind', () => {
    const queues = [
      queue('night', [
        ['post', 1],
        ['wand', 1],
      ]),
    ];
    expect(earlierMove(queues, 'wand')).toEqual({ rowId: 'wand', place: { group: { newAt: 1 } } });
    expect(laterMove(queues, 'post')).toEqual({ rowId: 'post', place: { group: { newAt: 2 } } });
  });

  it('undo puts it back in front of the row that followed it, as the rows stand now', () => {
    const before = [
      queue('night', [
        ['post', 1],
        ['wand', 2],
        ['mouse', 3],
      ]),
    ];
    const undo = undoMove(before, 'mouse');
    // Mouse went first, and someone else moved Wand handle to the end since.
    const after = [
      queue('night', [
        ['mouse', 1],
        ['post', 2],
        ['tail', 3],
        ['wand', 4],
      ]),
    ];
    expect(undo(after)).toEqual({ rowId: 'mouse', place: { group: { newAt: 5 } } });
    const back = undoMove(before, 'wand');
    expect(
      back([
        queue('night', [
          ['wand', 1],
          ['post', 2],
          ['mouse', 3],
        ]),
      ]),
    ).toEqual({
      rowId: 'wand',
      place: { group: { newAt: 3 } },
    });
  });

  it('undo returns a row to the group it shared, at its place', () => {
    const before = [
      queue('night', [
        ['post', 1],
        ['wand', 2],
        ['mouse', 2],
      ]),
    ];
    const undo = undoMove(before, 'mouse');
    const after = [
      queue('night', [
        ['mouse', 1],
        ['post', 2],
        ['wand', 3],
      ]),
    ];
    expect(undo(after)).toEqual({ rowId: 'mouse', place: { group: { join: 3 }, index: 1 } });
  });
});
