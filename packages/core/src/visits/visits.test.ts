import { describe, expect, it } from 'vitest';
import type { Presence } from '../presence/model.ts';
import type { ReadyEntry } from '../visit.ts';
import type { EngineValues } from './model.ts';
import {
  clearedAt,
  type VisitsInput,
  valuesInForce,
  visitsFor,
  walk,
  walkUnderWay,
  windowsOf,
} from './visits.ts';

const at = (hhmm: string, day = 5) => new Date(`2026-11-0${day}T${hhmm}:00Z`);
const MIN = 60;
const FARM: EngineValues = {
  intervalS: 90 * MIN,
  toleranceS: 20 * MIN,
  idleAllowance: 0,
  clearMinS: 0,
  clearMaxS: 0,
  spoolChangeMaxS: 300,
};
const show = (date: Date) => date.toISOString().slice(11, 16);
const seconds = (date: Date) => date.toISOString().slice(11, 19);

/** Presence at the farm; `userId` null is the staffed hours. */
const stretch = (from: Date, to: Date, userId: string | null = null): Presence => ({
  locationId: 'farm',
  userId,
  from,
  to,
});

const clears = (...times: Date[]): ReadyEntry[] =>
  times.map((readyAt, index) => ({ id: `p${index}`, readyAt, action: 'clear' }));

const visits = (presence: Presence[], options: Partial<VisitsInput> = {}) =>
  visitsFor({
    presence,
    farmValues: FARM,
    people: {},
    ready: [],
    lastVisitAt: null,
    now: at('00:00'),
    ...options,
  });

describe('windowsOf', () => {
  it('merges stretches that overlap or touch, in order', () => {
    expect(
      windowsOf([
        stretch(at('13:00'), at('21:30'), 'day'),
        stretch(at('22:00'), at('22:20'), 'evening'),
        stretch(at('08:00'), at('14:00'), 'morning'),
      ]),
    ).toEqual([
      { from: at('08:00'), to: at('21:30') },
      { from: at('22:00'), to: at('22:20') },
    ]);
  });
});

describe('visitsFor', () => {
  it('has no visit when nothing is ready', () => {
    expect(visits([stretch(at('08:00'), at('18:00'))])).toEqual([]);
  });

  it('leaves out a finish nobody can predict', () => {
    const presence = [stretch(at('08:00'), at('18:00'))];
    const found = visits(presence, { ready: clears(new Date(Number.NaN), at('10:00')) });
    expect(found?.map((visit) => visit.printers.map((printer) => printer.printerId))).toEqual([
      ['p1'],
    ]);
  });

  it('the three-people example of 4.8 gives visits at 10:00, 13:30 and 22:00 and none at 08:00 or 21:30', () => {
    const presence = [
      stretch(at('08:00'), at('14:00'), 'morning'),
      stretch(at('13:00'), at('21:30'), 'day'),
      stretch(at('20:00'), at('20:20'), 'evening'),
      stretch(at('22:00'), at('22:20'), 'evening'),
    ];
    const found = visits(presence, { ready: clears(at('10:00'), at('13:30'), at('21:50')) });
    expect(found?.map((visit) => [show(visit.at), visit.userIds])).toEqual([
      ['10:00', ['morning']],
      ['13:30', ['morning', 'day']],
      ['22:00', ['evening']],
    ]);
    expect(clearedAt('p2', found ?? null)?.doneAt).toEqual(at('22:00'));
  });

  it('a print ready after the last visit plus the interval is cleared at its end; one ready before waits for the interval', () => {
    const under = (ready: Date) =>
      visits([stretch(at('08:00'), at('18:00'))], {
        now: at('10:00'),
        lastVisitAt: at('09:45'),
        ready: clears(ready),
      });
    expect(clearedAt('p0', under(at('10:30')))?.doneAt).toEqual(at('11:15'));
    expect(clearedAt('p0', under(at('12:00')))?.doneAt).toEqual(at('12:00'));
  });

  it('a separate drop-in needs no interval after a shift', () => {
    const found = visits(
      [stretch(at('13:00'), at('21:30'), 'day'), stretch(at('22:00'), at('22:20'), 'evening')],
      { now: at('21:40'), lastVisitAt: at('21:30'), ready: clears(at('21:50')) },
    );
    expect(found?.map((visit) => show(visit.at))).toEqual(['22:00']);
  });

  it('the staffed hours list nobody', () => {
    const found = visits([stretch(at('08:00'), at('18:00'))], { ready: clears(at('10:00')) });
    expect(found?.[0]?.userIds).toEqual([]);
    expect(found?.[0]?.locationId).toBe('farm');
  });

  it('calls no time that has passed', () => {
    const found = visits([stretch(at('08:00'), at('18:00'))], {
      now: at('12:00'),
      ready: clears(at('10:00')),
    });
    expect(found?.[0]?.at).toEqual(at('12:00'));
  });

  it('plans with an allowance of 0 whatever people set', () => {
    const found = visits([stretch(at('08:00'), at('18:00'), 'whiskers')], {
      people: { whiskers: { idleAllowance: 3 } },
      farmValues: { ...FARM, idleAllowance: 3 },
      ready: clears(at('10:00')),
    });
    expect(found?.[0]?.at).toEqual(at('10:00'));
  });

  it('a night at the cattery (review 6.4)', () => {
    const found = visits([stretch(at('08:00'), at('14:00'), 'morning')], {
      farmValues: { ...FARM, clearMaxS: 90 },
      now: at('02:00'),
      ready: [
        { id: 'socks', readyAt: at('07:50'), action: 'clear' },
        { id: 'tiger', readyAt: at('06:20'), action: 'clear' },
      ],
    });
    expect(found).toHaveLength(1);
    expect(found?.[0]?.at).toEqual(at('08:00'));
    expect(
      found?.[0]?.printers.map((printer) => [printer.printerId, seconds(printer.doneAt)]),
    ).toEqual([
      ['tiger', '08:01:30'],
      ['socks', '08:03:00'],
    ]);
  });

  it('a location without presence has no visits', () => {
    const found = visits([], { ready: clears(at('10:00')) });
    expect(found).toBeNull();
    expect(clearedAt('p0', found)).toBeNull();
  });
});

describe('visit values per person', () => {
  // The morning shift works 08:00-14:00 and the day shift 13:00-21:30; from 14:00 on something
  // is ready every ten minutes, so a visit comes as soon as the rules allow.
  const presence = [
    stretch(at('08:00'), at('14:00'), 'morning'),
    stretch(at('13:00'), at('21:30'), 'day'),
  ];
  const ready = clears(
    ...Array.from({ length: 46 }, (_, i) => new Date(at('14:00').getTime() + i * 10 * MIN * 1000)),
  );
  const plan = (people: VisitsInput['people']) => visits(presence, { ready, people }) ?? [];

  it('uses the farm values for a person who sets none', () => {
    expect(plan({}).map((visit) => show(visit.at))).toEqual([
      '14:20',
      '15:50',
      '17:20',
      '18:50',
      '20:20',
      '21:30',
    ]);
  });

  it('follows the interval of the person on shift', () => {
    expect(plan({ day: { intervalS: 60 * MIN } }).map((visit) => show(visit.at))).toEqual([
      '14:20',
      '15:20',
      '16:20',
      '17:20',
      '18:20',
      '19:20',
      '20:20',
      '21:20',
      '21:30',
    ]);
  });

  it('takes the tolerance of the person whose interval is in force', () => {
    const [shared] = plan({
      morning: { toleranceS: 30 * MIN },
      day: { intervalS: 60 * MIN, toleranceS: 10 * MIN },
    });
    expect(shared?.at).toEqual(at('14:10'));
    expect(shared?.userIds).toEqual(['day']);
  });

  it('takes the larger tolerance when the intervals are equal', () => {
    const people = { morning: { toleranceS: 30 * MIN }, day: { toleranceS: 10 * MIN } };
    expect(plan(people)[0]?.at).toEqual(at('14:30'));
    expect(valuesInForce({ presence, farmValues: FARM, people }, at('13:30')).toleranceS).toBe(
      30 * MIN,
    );
  });
});

describe('clearedAt', () => {
  const presence = [stretch(at('22:00'), at('23:00')), stretch(at('08:00', 6), at('09:00', 6))];

  it('waits for the visit when a print ends before it', () => {
    const found = visits(presence, { ready: clears(at('21:40')) });
    expect(clearedAt('p0', found)).toEqual({
      doneAt: at('22:00'),
      visitAt: at('22:00'),
      latestAt: at('22:20'),
    });
  });

  it('pushes a print that ends after closing to the next morning', () => {
    const found = visits(presence, { ready: clears(at('23:15')) });
    expect(clearedAt('p0', found)?.doneAt).toEqual(at('08:00', 6));
  });

  it('knows nothing after the last visit', () => {
    const found = visits(presence, { ready: clears(at('10:00', 6)) });
    expect(clearedAt('p0', found)).toBeNull();
  });

  it('tells a printer clear from its own spool change', () => {
    const found = visits(presence, {
      ready: [
        { id: 'luna', readyAt: at('22:30'), action: 'spool_change' },
        { id: 'luna', readyAt: at('23:30'), action: 'clear' },
      ],
    });
    expect(clearedAt('luna', found, 'spool_change')?.visitAt).toEqual(at('22:30'));
    expect(clearedAt('luna', found)?.visitAt).toEqual(at('08:00', 6));
  });
});

describe('walk', () => {
  const values = { ...FARM, clearMaxS: 90 };

  it('the walk puts a spool change after a clear with its own time', () => {
    const found = visits([stretch(at('08:00'), at('12:00'))], {
      farmValues: values,
      ready: [
        { id: 'tiger', action: 'spool_change', readyAt: at('07:10') },
        { id: 'luna', action: 'clear', readyAt: at('07:00') },
        { id: 'socks', action: 'spool_change', readyAt: at('07:30') },
        { id: 'mittens', action: 'clear', readyAt: at('07:20') },
      ],
    });
    expect(
      found?.[0]?.printers.map((printer) => [printer.printerId, seconds(printer.doneAt)]),
    ).toEqual([
      ['luna', '08:01:30'],
      ['tiger', '08:06:30'],
      ['mittens', '08:08:00'],
      ['socks', '08:13:00'],
    ]);
  });

  it('waits for a printer that becomes ready during the visit', () => {
    const [done] = walk(
      { at: at('08:00') },
      [{ printerId: 'luna', kind: 'clear', readyAt: at('08:10') }],
      values,
    );
    expect(done?.doneAt).toEqual(new Date(at('08:10').getTime() + 90_000));
  });
});

describe('a walk under way (scheduler spec 18.9)', () => {
  // Whiskers is on site all morning; the interval is 90 minutes.
  const morning = [stretch(at('08:00'), at('12:00'), 'whiskers')];
  // Three printers finished in the night and wait to be cleared.
  const night = clears(at('05:10'), at('05:20'), at('05:30'));

  it('clears the printers that wait on the walk that just cleared another', () => {
    // Whiskers cleared Luna at 08:23 a moment ago and is walking along the others.
    const plan = visits(morning, {
      ready: night,
      lastVisitAt: new Date(at('08:23').getTime() - 500),
      now: at('08:23'),
    });
    expect(plan?.map((visit) => show(visit.at))).toEqual(['08:23']);
  });

  it('counts a walk under way only while printers wait for it', () => {
    const input = (ready: ReadyEntry[]): VisitsInput => ({
      presence: morning,
      farmValues: FARM,
      people: {},
      ready,
      lastVisitAt: at('08:22'),
      now: at('08:23'),
    });
    expect(walkUnderWay(input(night))).toBe(true);
    expect(walkUnderWay(input(clears(at('08:40'))))).toBe(false);
  });

  it('holds them for the interval once the walk has been over for longer than its longest action', () => {
    // Nobody cleared anything for six minutes, more than the five a spool change takes.
    const plan = visits(morning, { ready: night, lastVisitAt: at('08:17'), now: at('08:23') });
    expect(plan?.map((visit) => show(visit.at))).toEqual(['09:47']);
  });

  it('leaves a printer that is not ready yet to the next visit', () => {
    const plan = visits(morning, {
      ready: clears(at('08:40')),
      lastVisitAt: at('08:22'),
      now: at('08:23'),
    });
    expect(plan?.map((visit) => show(visit.at))).toEqual(['09:52']);
  });
});
