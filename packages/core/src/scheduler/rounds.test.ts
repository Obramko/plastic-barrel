import { describe, expect, it } from 'vitest';
import type { Presence, RoundValues } from './model.ts';
import { clearAt, type RoundsInput, roundsFor, valuesInForce, walk } from './rounds.ts';

const at = (hhmm: string, day = 5) => new Date(`2026-11-0${day}T${hhmm}:00Z`);
const MIN = 60;
const FARM: RoundValues = {
  intervalS: 90 * MIN,
  toleranceS: 20 * MIN,
  clearMaxS: 90,
  spoolChangeMaxS: 300,
};
const show = (date: Date) => date.toISOString().slice(11, 16);

/** Presence at the farm; `userId` null is the staffed hours. */
const stretch = (from: Date, to: Date, userId: string | null = null): Presence => ({
  locationId: 'farm',
  userId,
  from,
  to,
});

const rounds = (presence: Presence[], options: Partial<RoundsInput> = {}) =>
  roundsFor({
    presence,
    farmValues: FARM,
    people: {},
    finishes: [],
    lastVisitAt: null,
    now: at('00:00'),
    ...options,
  });

describe('roundsFor', () => {
  it('makes one round of a stretch shorter than the minimum interval', () => {
    expect(rounds([stretch(at('22:00'), at('23:00'))])).toEqual([
      { locationId: 'farm', at: at('22:00'), latestAt: at('23:00'), userIds: [] },
    ]);
  });

  it('without finishes keeps only the anchors at the ends of a long stretch', () => {
    expect(rounds([stretch(at('08:00'), at('18:00'))])).toEqual([
      { locationId: 'farm', at: at('08:00'), latestAt: at('08:20'), userIds: [] },
      { locationId: 'farm', at: at('18:00'), latestAt: at('18:00'), userIds: [] },
    ]);
  });

  it('leaves out a finish nobody can predict, so it cannot disorder the others', () => {
    const finishes = [at('17:30'), at('08:10'), at('08:40'), at('09:40'), at('11:00')];
    const known = rounds([stretch(at('08:00'), at('18:00'))], { finishes });
    for (let place = 0; place <= finishes.length; place += 1) {
      const withUnknown = [
        ...finishes.slice(0, place),
        new Date(Number.NaN),
        ...finishes.slice(place),
      ];
      expect(rounds([stretch(at('08:00'), at('18:00'))], { finishes: withUnknown })).toEqual(known);
    }
  });

  it('forms rounds from predicted finishes, no closer than the minimum interval', () => {
    const found = rounds([stretch(at('08:00'), at('18:00'))], {
      // 08:10 joins the 08:00 round; 08:40 waits for 09:30; 11:00 and 17:30 get a round each.
      finishes: [at('17:30'), at('08:10'), at('08:40'), at('09:40'), at('11:00')],
    });
    expect(found.map((round) => show(round.at))).toEqual([
      '08:00',
      '09:30',
      '11:00',
      '17:30',
      '18:00',
    ]);
  });

  it('never lets the tolerance run past the end of the stretch', () => {
    const found = rounds([stretch(at('20:00'), at('23:00'))], { finishes: [at('22:50')] });
    expect(found.at(-2)).toEqual({
      locationId: 'farm',
      at: at('22:50'),
      latestAt: at('23:00'),
      userIds: [],
    });
    expect(found.at(-1)).toEqual({
      locationId: 'farm',
      at: at('23:00'),
      latestAt: at('23:00'),
      userIds: [],
    });
  });

  it('a stretch of nobody uses the farm values and lists nobody', () => {
    const found = rounds([stretch(at('08:00'), at('18:00'))], {
      people: { whiskers: { intervalS: 30 * MIN } },
      finishes: [at('08:40')],
    });
    expect(found.map((round) => show(round.at))).toEqual(['08:00', '09:30', '18:00']);
    expect(found.every((round) => round.userIds.length === 0)).toBe(true);
  });

  it('the three-people example of spec 4.8', () => {
    const presence = [
      stretch(at('08:00'), at('14:00'), 'morning'),
      stretch(at('13:00'), at('21:30'), 'day'),
      stretch(at('20:00'), at('20:20'), 'evening'),
      stretch(at('22:00'), at('22:20'), 'evening'),
    ];
    const found = rounds(presence, { finishes: [at('10:00'), at('13:30'), at('21:50')] });
    expect(found.map((round) => [show(round.at), round.userIds])).toEqual([
      ['08:00', ['morning']],
      ['10:00', ['morning']],
      ['13:30', ['morning', 'day']],
      ['21:30', ['day']],
      // 30 minutes after the 21:30 round: a round of its own, with no interval to keep.
      ['22:00', ['evening']],
    ]);
    expect(clearAt(at('21:50'), found)).toEqual(at('22:00'));
  });

  it('the first round of a stretch under way waits the interval after a last visit in it', () => {
    const found = rounds([stretch(at('08:00'), at('18:00'))], {
      now: at('10:00'),
      lastVisitAt: at('09:45'),
    });
    expect(found.map((round) => show(round.at))).toEqual(['11:15', '18:00']);
  });

  it('a stretch under way with no visit in it has its first round now', () => {
    const found = rounds([stretch(at('08:00'), at('18:00'))], {
      now: at('10:00'),
      lastVisitAt: at('07:00'),
    });
    expect(found.map((round) => show(round.at))).toEqual(['10:00', '18:00']);
  });

  it('the first round never passes the stretch end', () => {
    const found = rounds([stretch(at('08:00'), at('11:00'))], {
      now: at('10:00'),
      lastVisitAt: at('09:45'),
    });
    expect(found).toEqual([
      { locationId: 'farm', at: at('11:00'), latestAt: at('11:00'), userIds: [] },
    ]);
  });

  it('a separate drop-in after a shift has its round at its start', () => {
    const found = rounds(
      [stretch(at('13:00'), at('21:30'), 'day'), stretch(at('22:00'), at('22:20'), 'evening')],
      { now: at('21:40'), lastVisitAt: at('21:30') },
    );
    expect(found.map((round) => show(round.at))).toEqual(['22:00']);
  });

  it('leaves out stretches that ended and those past the horizon', () => {
    const found = rounds(
      [
        stretch(at('08:00'), at('09:00')),
        stretch(at('22:00'), at('22:30')),
        stretch(at('08:00', 7), at('09:00', 7)),
      ],
      { now: at('12:00'), horizonS: 24 * 3600 },
    );
    expect(found.map((round) => show(round.at))).toEqual(['22:00']);
  });
});

describe('round values per person', () => {
  // The morning shift works 08:00-14:00 and the day shift 13:00-21:30; from 14:00 on something
  // finishes every ten minutes, so a round comes as soon as the rules allow.
  const presence = [
    stretch(at('08:00'), at('14:00'), 'morning'),
    stretch(at('13:00'), at('21:30'), 'day'),
  ];
  const finishes = Array.from(
    { length: 46 },
    (_, i) => new Date(at('14:00').getTime() + i * 10 * MIN * 1000),
  );
  const plan = (people: RoundsInput['people']) =>
    rounds(presence, { finishes, people }).filter((round) => round.at >= at('14:00'));

  it('uses the farm values for a person who sets none', () => {
    expect(plan({}).map((round) => show(round.at))).toEqual([
      '14:00',
      '15:30',
      '17:00',
      '18:30',
      '20:00',
      '21:30',
    ]);
  });

  it('follows the interval of the person on shift', () => {
    expect(plan({ day: { intervalS: 60 * MIN } }).map((round) => show(round.at))).toEqual([
      '14:00',
      '15:00',
      '16:00',
      '17:00',
      '18:00',
      '19:00',
      '20:00',
      '21:00',
      '21:30',
    ]);
  });

  it('takes the tolerance of the person whose interval is in force', () => {
    const [shared] = plan({
      morning: { toleranceS: 30 * MIN },
      day: { intervalS: 60 * MIN, toleranceS: 10 * MIN },
    });
    expect(shared).toEqual({
      locationId: 'farm',
      at: at('14:00'),
      latestAt: at('14:10'),
      userIds: ['morning', 'day'],
    });
  });

  it('takes the larger tolerance when the intervals are equal', () => {
    const people = { morning: { toleranceS: 30 * MIN }, day: { toleranceS: 10 * MIN } };
    expect(plan(people)[0]?.latestAt).toEqual(at('14:30'));
    expect(valuesInForce({ presence, farmValues: FARM, people }, at('13:30')).toleranceS).toBe(
      30 * MIN,
    );
  });
});

describe('clearAt', () => {
  const found = rounds([
    stretch(at('22:00'), at('23:00')),
    stretch(at('08:00', 6), at('09:00', 6)),
  ]);

  it('waits for the round when a print ends before it', () => {
    expect(clearAt(at('21:40'), found)).toEqual(at('22:00'));
  });

  it('clears at the end of the print while someone is there', () => {
    expect(clearAt(at('22:40'), found)).toEqual(at('22:40'));
  });

  it('pushes a print that ends after closing to the next morning', () => {
    expect(clearAt(at('23:15'), found)).toEqual(at('08:00', 6));
  });

  it('knows nothing after the last round', () => {
    expect(clearAt(at('10:00', 6), found)).toBeNull();
  });
});

describe('walk', () => {
  it('the walk puts a spool change after a clear with its own time', () => {
    const round = { locationId: 'farm', at: at('08:00'), latestAt: at('08:20'), userIds: [] };
    const done = walk(
      round,
      [
        { printerId: 'tiger', kind: 'spool_change', readyAt: at('07:10') },
        { printerId: 'luna', kind: 'clear', readyAt: at('07:00') },
        { printerId: 'socks', kind: 'spool_change', readyAt: at('07:30') },
        { printerId: 'mittens', kind: 'clear', readyAt: at('07:20') },
      ],
      FARM,
    );
    expect(
      done.map((action) => [action.printerId, action.doneAt.toISOString().slice(11, 19)]),
    ).toEqual([
      ['luna', '08:01:30'],
      ['tiger', '08:06:30'],
      ['mittens', '08:08:00'],
      ['socks', '08:13:00'],
    ]);
  });

  it('waits for a printer that becomes ready during the round', () => {
    const round = { locationId: 'farm', at: at('08:00'), latestAt: at('08:20'), userIds: [] };
    const [done] = walk(round, [{ printerId: 'luna', kind: 'clear', readyAt: at('08:10') }], FARM);
    expect(done?.doneAt).toEqual(new Date(at('08:10').getTime() + 90_000));
  });
});
