import { describe, expect, it } from 'vitest';
import { type Candidate, candidatesOf } from './candidates.ts';
import { chooseOne, lands, visitDistance } from './choose.ts';
import {
  at,
  HANDLE,
  input,
  location,
  MIN,
  PLATES,
  plate,
  printer,
  queue,
  row,
} from './fixtures.ts';
import type { DecideLocation, PlannedVisitTime } from './model.ts';

function visit(time: string, dayOffset = 0, printerIds = ['whiskers']): PlannedVisitTime {
  const opens = at(time, dayOffset);
  return {
    at: opens,
    opensAt: opens,
    latestAt: new Date(opens.getTime() + 30 * MIN * 1000),
    printerIds,
  };
}

function candidates(now: Date, plateIds: string[], where: Partial<DecideLocation>): Candidate[] {
  const tom = printer('Tom', { queueIds: ['Day'] });
  const queues = [queue('Day', [row('Day', plateIds, 30)])];
  return candidatesOf(tom, input(now, [tom], queues, { location: where }), new Map()).candidates;
}

describe('the visits a plate can meet (rethink spec 7.3)', () => {
  it('a ready time lands in a visit from its tolerance before the opening to its last ready time', () => {
    const where = location({ visits: [visit('16:45')] });
    expect(lands(at('16:15'), where)?.at).toEqual(at('16:45'));
    expect(lands(at('17:15'), where)?.at).toEqual(at('16:45'));
    expect(lands(at('16:14'), where)).toBeNull();
    expect(lands(at('17:16'), where)).toBeNull();
  });

  it('a plate ready while nobody is there is measured to the first visit of the next window', () => {
    const where = location({ visits: [visit('09:10', 1)] });
    expect(visitDistance(at('05:00', 1), where)).toEqual({
      visitAt: at('09:10', 1),
      distanceS: 4 * 3600 + 600,
    });
    const empty = location();
    expect(visitDistance(at('05:00', 1), empty)).toEqual({
      visitAt: at('08:00', 1),
      distanceS: 3 * 3600,
    });
  });

  it('inside presence with no planned visit there is nothing to be near', () => {
    expect(visitDistance(at('12:00'), location())).toBeNull();
  });
});

describe('choosing among a printer’s candidates (rethink spec 7.3 rules 1, 3, 4)', () => {
  it('the variant that lands in the visit at 16:45 beats the bigger variant that misses it', () => {
    const where = { visits: [visit('16:45')] };
    const choice = chooseOne(
      candidates(at('14:15'), ['Wand handles x10', 'Wand handles x6'], where),
      location(where),
    );
    expect(choice.chosen.plateId).toBe('Wand handles x6');
    expect(choice.rule).toBe('planned_visit');
    expect(choice.visitAt).toEqual(at('16:45'));
    expect(choice.others).toEqual([
      expect.objectContaining({ plateId: 'Wand handles x10', why: 'misses_visit' }),
    ]);
  });

  it('with no planned visit, the first variant of the first row wins (bigger plates first, spec 5.3)', () => {
    const choice = chooseOne(
      candidates(at('09:00'), ['Wand handles x10', 'Wand handles x6'], {}),
      location(),
    );
    expect(choice.chosen.plateId).toBe('Wand handles x10');
    expect(choice.rule).toBe('order');
    expect(choice.visitAt).toBeNull();
    // Both are cleared today, so the shorter variant of the row drops out (7.3d).
    expect(choice.others).toEqual([
      expect.objectContaining({ plateId: 'Wand handles x6', why: 'shorter' }),
    ]);
  });

  it('a night plate: the variant that ends nearest the 08:00 visit wins', () => {
    const where = { presenceEnd: at('18:00') };
    const choice = chooseOne(
      candidates(at('22:00'), ['Laser mouse x2', 'Laser mouse x4'], where),
      location(where),
    );
    expect(choice.chosen.plateId).toBe('Laser mouse x4');
    expect(choice.rule).toBe('nearest_visit');
    expect(choice.visitAt).toEqual(at('08:00', 1));
    expect(choice.others).toEqual([
      expect.objectContaining({ plateId: 'Laser mouse x2', why: 'farther_from_visit' }),
    ]);
  });

  it('a night plate does not land in the morning visit just because that visit clears it', () => {
    const where = { visits: [visit('08:00', 1)] };
    const choice = chooseOne(
      candidates(at('22:00'), ['Laser mouse x2', 'Laser mouse x4'], where),
      location(where),
    );
    expect(choice.rule).toBe('nearest_visit');
    expect(choice.chosen.plateId).toBe('Laser mouse x4');
  });

  it('equal distances fall to the order of the rows', () => {
    const tom = printer('Tom', { queueIds: ['Night'] });
    const first = row('Night', ['Laser mouse x2'], 2, { position: 1 });
    const second = row('Night', ['Laser mouse x2'], 2, { position: 2 });
    const night = input(at('22:00'), [tom], [queue('Night', [second, first])]);
    const set = candidatesOf(tom, night, new Map());
    const choice = chooseOne(set.candidates, location());
    expect(choice.chosen.rowId).toBe(first.id);
    expect(choice.rule).toBe('order');
    expect(choice.others).toEqual([
      expect.objectContaining({ rowId: second.id, why: 'later_in_order' }),
    ]);
  });

  describe('a candidate that lands in a visit after the visit’s time (owner, 9 December)', () => {
    // Whiskers is ready at 10:15. Feather clips (1.75 h) are ready at 12:00, Wand handles x6 (2.5 h)
    // at 12:45. The visit takes ready times from 45 minutes before it opens to its last ready time,
    // so both land in it. A plate is measured by how long Whiskers waits for the visit.
    function rows(...plateIds: string[]) {
      const whiskers = printer('Whiskers', { queueIds: ['Day'] });
      const day = queue(
        'Day',
        plateIds.map((plateId, index) => row('Day', [plateId], 30, { position: index + 1 })),
      );
      return candidatesOf(whiskers, input(at('10:15'), [whiskers], [day]), new Map()).candidates;
    }

    function visitAt(time: string, latest: string): PlannedVisitTime {
      return {
        at: at(time),
        opensAt: new Date(at(time).getTime() - 10 * MIN * 1000),
        latestAt: at(latest),
        printerIds: ['mittens'],
      };
    }

    it('one ready 5 minutes after the visit waits for nothing and beats one ready 40 minutes before it', () => {
      const where = location({ visits: [visitAt('12:40', '13:15')], toleranceS: 45 * MIN });
      const choice = chooseOne(rows('Feather clips x24', 'Wand handles x6'), where);
      expect(choice.chosen.plateId).toBe('Wand handles x6');
      expect(choice.rule).toBe('planned_visit');
      expect(choice.visitAt).toEqual(at('12:40'));
      expect(choice.others).toEqual([
        expect.objectContaining({ plateId: 'Feather clips x24', why: 'farther_from_visit' }),
      ]);
    });

    it('one ready at the visit and one ready after it both wait for nothing: the order of rows decides', () => {
      const where = location({ visits: [visitAt('12:00', '12:50')], toleranceS: 45 * MIN });
      const choice = chooseOne(rows('Feather clips x24', 'Wand handles x6'), where);
      expect(choice.chosen.plateId).toBe('Feather clips x24');
      expect(choice.rule).toBe('planned_visit');
      expect(choice.visitAt).toEqual(at('12:00'));
      expect(choice.others).toEqual([
        expect.objectContaining({ plateId: 'Wand handles x6', why: 'later_in_order' }),
      ]);
    });
  });

  describe('a candidate with no planned visit after it, inside presence (owner, 25 November)', () => {
    // Whiskers is ready at 11:00. Mittens's plate is cleared at 13:05; its visit takes ready times up
    // to 13:15. Wand handles x6 (2.5 h) is ready at 13:30, after it, with nothing planned later;
    // feather clips (1.75 h) are ready at 12:45, 20 minutes before it, and do not land (tolerance 10
    // minutes).
    const mittens: PlannedVisitTime = {
      at: at('13:05'),
      opensAt: at('13:05'),
      latestAt: at('13:15'),
      printerIds: ['mittens'],
    };
    const where = location({ visits: [mittens], toleranceS: 10 * MIN });

    function rows(...plateIds: string[]) {
      const whiskers = printer('Whiskers', { queueIds: ['Day'] });
      const day = queue(
        'Day',
        plateIds.map((plateId, index) => row('Day', [plateId], 30, { position: index + 1 })),
      );
      const set = candidatesOf(whiskers, input(at('11:00'), [whiskers], [day]), new Map());
      return set.candidates;
    }

    it('is as near as the nearest candidate, so the order of rows decides: the long row first wins', () => {
      const choice = chooseOne(rows('Wand handles x6', 'Feather clips x24'), where);
      expect(choice.chosen.plateId).toBe('Wand handles x6');
      expect(choice.rule).toBe('order');
      expect(choice.visitAt).toBeNull();
      expect(choice.others).toEqual([
        expect.objectContaining({ plateId: 'Feather clips x24', why: 'later_in_order' }),
      ]);
    });

    it('the short row first wins by the same order', () => {
      const choice = chooseOne(rows('Feather clips x24', 'Wand handles x6'), where);
      expect(choice.chosen.plateId).toBe('Feather clips x24');
      expect(choice.rule).toBe('order');
      expect(choice.visitAt).toEqual(at('13:05'));
      expect(choice.others).toEqual([
        expect.objectContaining({ plateId: 'Wand handles x6', why: 'later_in_order' }),
      ]);
    });

    it('a candidate farther from the visit than the nearest still loses', () => {
      // Laser mouse x2 (4 h) is ready at 15:00, an hour before Tom's visit at 16:00; the clips are
      // 20 minutes from Mittens's visit at 13:05.
      const later: PlannedVisitTime = {
        at: at('16:00'),
        opensAt: at('16:00'),
        latestAt: at('16:10'),
        printerIds: ['tom'],
      };
      const both = location({ visits: [mittens, later], toleranceS: 10 * MIN });
      const choice = chooseOne(rows('Laser mouse x2', 'Feather clips x24'), both);
      expect(choice.chosen.plateId).toBe('Feather clips x24');
      expect(choice.rule).toBe('nearest_visit');
      expect(choice.others).toEqual([
        expect.objectContaining({ plateId: 'Laser mouse x2', why: 'farther_from_visit' }),
      ]);
    });
  });
});

describe('the longest variant of a row while people are here (rethink spec 7.3d)', () => {
  // People are here from 08:00 to 18:00. Wand handles x6 prints 2.5 hours and x10 4 hours, in one row,
  // x6 first; Tom starts at once.
  const handles = ['Wand handles x6', 'Wand handles x10'];

  it('at 08:00 Tom takes x10, ready at 12:00, over x6 first in the row', () => {
    const choice = chooseOne(candidates(at('08:00'), handles, {}), location());
    expect(choice.chosen.plateId).toBe('Wand handles x10');
    expect(choice.rule).toBe('order');
    expect(choice.others).toEqual([
      expect.objectContaining({ plateId: 'Wand handles x6', why: 'shorter' }),
    ]);
  });

  it('at 15:00 x10 is ready at 19:00, after people leave, so x6 ready at 17:30 stands for the row', () => {
    const choice = chooseOne(candidates(at('15:00'), handles, {}), location());
    expect(choice.chosen.plateId).toBe('Wand handles x6');
    expect(choice.others).toEqual([
      expect.objectContaining({ plateId: 'Wand handles x10', why: 'ends_without_people' }),
    ]);
  });

  it('at 16:00 no variant is cleared today: nothing drops out, and x10 is nearer the 08:00 visit', () => {
    const choice = chooseOne(candidates(at('16:00'), handles, {}), location());
    expect(choice.chosen.plateId).toBe('Wand handles x10');
    expect(choice.rule).toBe('nearest_visit');
    expect(choice.others).toEqual([
      expect.objectContaining({ plateId: 'Wand handles x6', why: 'farther_from_visit' }),
    ]);
  });

  it('a visit at 10:30 takes x6 and x10 lands nowhere: the planned visit still comes first', () => {
    const where = { visits: [visit('10:30')] };
    const choice = chooseOne(candidates(at('08:00'), handles, where), location(where));
    expect(choice.chosen.plateId).toBe('Wand handles x6');
    expect(choice.rule).toBe('planned_visit');
    expect(choice.others).toEqual([
      expect.objectContaining({ plateId: 'Wand handles x10', why: 'misses_visit' }),
    ]);
  });

  it('visits at 10:30 and 12:15: x10 lands in the later one and wins, though Tom waits 15 minutes', () => {
    const where = { visits: [visit('10:30'), visit('12:15')] };
    const choice = chooseOne(candidates(at('08:00'), handles, where), location(where));
    expect(choice.chosen.plateId).toBe('Wand handles x10');
    expect(choice.rule).toBe('planned_visit');
    expect(choice.visitAt).toEqual(at('12:15'));
    expect(choice.others).toEqual([
      expect.objectContaining({ plateId: 'Wand handles x6', why: 'shorter' }),
    ]);
  });

  it('feather clips in a row of their own stay in, and win by the order of rows', () => {
    const tom = printer('Tom', { queueIds: ['Day'] });
    const clips = row('Day', ['Feather clips x24'], 24, { position: 1 });
    const wands = row('Day', handles, 30, { position: 2 });
    const day = input(at('08:00'), [tom], [queue('Day', [clips, wands])]);
    const choice = chooseOne(candidatesOf(tom, day, new Map()).candidates, location());
    expect(choice.chosen.plateId).toBe('Feather clips x24');
    expect(choice.rule).toBe('order');
    expect(choice.others).toEqual([
      expect.objectContaining({ plateId: 'Wand handles x6', why: 'shorter' }),
      expect.objectContaining({ plateId: 'Wand handles x10', why: 'later_in_order' }),
    ]);
  });

  it('two variants of one length both stay, and the order of variants decides', () => {
    const tom = printer('Tom', { queueIds: ['Day'] });
    const blue = plate('Wand handles x10 blue', 4, { [HANDLE]: 10 });
    const wands = row('Day', ['Wand handles x6', 'Wand handles x10', blue.id], 30);
    const day = input(at('08:00'), [tom], [queue('Day', [wands])], { plates: [...PLATES, blue] });
    const choice = chooseOne(candidatesOf(tom, day, new Map()).candidates, location());
    expect(choice.chosen.plateId).toBe('Wand handles x10');
    expect(choice.others).toEqual([
      expect.objectContaining({ plateId: 'Wand handles x6', why: 'shorter' }),
      expect.objectContaining({ plateId: blue.id, why: 'later_in_order' }),
    ]);
  });
});

describe('a tie with rows of several orders (order dates spec)', () => {
  const plates = ['Handles', 'Clips', 'Posts', 'Mice', 'Feathers'].map((id) =>
    plate(id, 2, { [id]: 1 }),
  );
  const of = (id: string, orderId: string | null, made: number) => ({
    ...row('Day', [id], 1, { orderId }),
    targets: { [id]: null },
    progress: {
      [id]: {
        target: null,
        made: 0,
        printing: 0,
        left: 100 - made,
        ...(orderId === null
          ? {}
          : { order: { needed: 100, made, printing: 0, left: 100 - made } }),
      },
    },
  });

  it('chooses the same whatever order the candidates come in', () => {
    const tom = printer('Tom', { queueIds: ['Day'] });
    const rows = [
      of('Handles', 'wands', 50),
      of('Posts', null, 0),
      of('Mice', 'mice', 10),
      of('Clips', 'wands', 20),
      of('Feathers', 'wands', 20),
    ];
    const farm = input(at('10:00'), [tom], [queue('Day', rows)], {
      plates,
      orders: { wands: 'active', mice: 'active' },
    });
    const found = candidatesOf(tom, farm, new Map()).candidates;
    expect(found).toHaveLength(5);
    for (const pool of permutations(found)) {
      const choice = chooseOne(pool, location());
      expect(choice.chosen.plateId).toBe('Clips');
      expect(choice.others.map((other) => [other.plateId, other.why])).toEqual([
        ['Handles', 'more_kits_made'],
        ['Posts', 'later_in_order'],
        ['Mice', 'later_in_order'],
        ['Feathers', 'later_in_order'],
      ]);
    }
  });
});

function permutations<T>(list: T[]): T[][] {
  if (list.length <= 1) return [list];
  return list.flatMap((one, index) =>
    permutations(list.filter((_, other) => other !== index)).map((rest) => [one, ...rest]),
  );
}
