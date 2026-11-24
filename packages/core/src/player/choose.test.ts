import { describe, expect, it } from 'vitest';
import { type Candidate, candidatesOf } from './candidates.ts';
import { chooseOne, lands, visitDistance } from './choose.ts';
import { at, input, location, MIN, printer, queue, row } from './fixtures.ts';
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
    expect(choice.others).toEqual([
      expect.objectContaining({ plateId: 'Wand handles x6', why: 'later_in_order' }),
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
});
