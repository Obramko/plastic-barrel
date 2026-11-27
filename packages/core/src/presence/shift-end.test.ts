import { describe, expect, it } from 'vitest';
import { exampleTime, workedExample } from '../scheduler/fixtures/worked-example.ts';
import type { SchedulerInput, SchedulerPrinterState } from '../scheduler/model.ts';
import type { Presence } from './model.ts';
import {
  endChoices,
  offShiftView,
  openEnds,
  type ShiftEndGate,
  shiftEndViews,
  withEnd,
} from './shift-end.ts';

const MIN = 60;
const t = (hhmm: string, days = 0) => exampleTime(hhmm, days);
const hhmm = (at: Date) =>
  at.toLocaleTimeString('en-GB', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit' });

const stretch = (userId: string, from: Date, to: Date, latestEnd?: Date): Presence => ({
  locationId: 'farm',
  userId,
  from,
  to,
  ...(latestEnd === undefined ? {} : { latestEnd }),
});

/** Ann works 09:00 to 18:00, maybe until 23:00; nobody else is there until 08:00 tomorrow. */
const ANN = stretch('ann', t('09:00'), t('18:00'), t('23:00'));
const TOMORROW = stretch('ann', t('08:00', 1), t('18:00', 1));

function farm(now: Date, presence: Presence[], states: Record<string, SchedulerPrinterState> = {}) {
  const input = workedExample(now);
  return {
    ...input,
    presence,
    people: { ann: { name: 'Ann' }, bob: { name: 'Bob' } },
    farmValues: { ...input.farmValues, intervalS: 0, toleranceS: 5 * MIN },
    printers: input.printers.map((p) => ({ ...p, state: states[p.id] ?? p.state })),
  } satisfies SchedulerInput;
}

const busy = (endsAt: Date): SchedulerPrinterState => ({
  kind: 'busy',
  endsAt,
  plateId: 'handles',
  parts: ['handle'],
  paused: false,
  needsSpool: false,
});

describe('openEnds (shift-end spec 3)', () => {
  it('Ann on site with a flexible end has one, with E at her own end', () => {
    expect(openEnds(farm(t('15:00'), [ANN, TOMORROW]))).toEqual([
      { userId: 'ann', locationId: 'farm', earliestEnd: t('18:00'), latestEnd: t('23:00') },
    ]);
  });

  it('Bob until 20:00 makes her E 20:00', () => {
    const bob = stretch('bob', t('12:00'), t('20:00'));
    expect(openEnds(farm(t('15:00'), [ANN, bob]))[0]?.earliestEnd).toEqual(t('20:00'));
  });

  it('Bob until 23:30 leaves her nothing to answer', () => {
    const bob = stretch('bob', t('12:00'), t('23:30'));
    expect(openEnds(farm(t('15:00'), [ANN, bob]))).toEqual([]);
  });

  it('nobody has one before the shift starts, nor once the question is closed', () => {
    expect(openEnds(farm(t('08:00'), [ANN]))).toEqual([]);
    expect(openEnds(farm(t('15:00'), [ANN]), (userId) => userId === 'ann')).toEqual([]);
  });

  it('two open ends each see the other leave at their own end', () => {
    const bob = stretch('bob', t('12:00'), t('17:00'), t('21:00'));
    expect(openEnds(farm(t('15:00'), [ANN, bob]))).toEqual([
      { userId: 'ann', locationId: 'farm', earliestEnd: t('18:00'), latestEnd: t('23:00') },
      { userId: 'bob', locationId: 'farm', earliestEnd: t('18:00'), latestEnd: t('21:00') },
    ]);
  });
});

describe('withEnd', () => {
  it("moves only the person's current stretch, and only later", () => {
    const input = farm(t('15:00'), [ANN, TOMORROW]);
    const [end] = openEnds(input);
    if (end === undefined) throw new Error('no open end');
    const late = withEnd(input, end, t('22:40'));
    expect(late.presence.map((p) => [hhmm(p.to), p.latestEnd])).toEqual([
      ['22:40', undefined],
      ['18:00', undefined],
    ]);
    expect(withEnd(input, end, t('17:00')).presence[0]?.to).toEqual(t('18:00'));
  });
});

describe('endChoices (spec 6)', () => {
  const states = {
    socks: busy(t('18:37')),
    ginger: busy(t('19:14')),
    nala: busy(t('19:16')),
    tiger: busy(t('19:48')),
    luna: busy(t('20:29')),
    pumpkin: busy(t('21:08')),
    smokey: busy(t('10:00', 1)),
    mittens: busy(t('22:36')),
  };
  const input = farm(t('15:00'), [ANN, TOMORROW], states);
  const [end] = openEnds(input);
  if (end === undefined) throw new Error('no open end');

  it('Ann sees 18:00, 18:40, 19:20, 19:50 and 22:40', () => {
    const choices = endChoices(input, end);
    expect(choices.map((c) => hhmm(c.until))).toEqual([
      '18:00',
      '18:40',
      '19:20',
      '19:50',
      '22:40',
    ]);
    expect(choices[2]?.printerIds.sort()).toEqual(['ginger', 'nala']);
  });

  it('a visit that clears a plate a scheduler will start is offered too', () => {
    // Everything ends tomorrow morning, but the queue player starts a plate on Socks that a visit
    // at 20:00 would clear, if Ann stays.
    const ids = input.printers.map((p) => p.id);
    const none = farm(
      t('15:00'),
      [ANN, TOMORROW],
      Object.fromEntries(ids.map((id) => [id, busy(t('10:00', 1))])),
    );
    const seen: Date[] = [];
    const choices = endChoices(none, end, {
      withStarts: (staying, locations) => {
        seen.push(...staying.presence.filter((p) => p.userId === 'ann').map((p) => p.to));
        return locations.map((location) => ({
          ...location,
          visits: [
            {
              locationId: location.locationId,
              opensAt: t('20:00'),
              at: t('20:00'),
              windowEndsAt: t('23:00'),
              latestAt: t('20:00'),
              userIds: ['ann'],
              printers: [
                {
                  printerId: 'socks',
                  action: 'clear' as const,
                  readyAt: t('20:00'),
                  doneAt: t('20:02'),
                  likelyNext: null,
                },
              ],
            },
          ],
        }));
      },
    });
    // The starts are played with Ann staying until her latest end.
    expect(seen).toContainEqual(t('23:00'));
    expect(choices.map((c) => [hhmm(c.until), c.printerIds])).toEqual([
      ['18:00', []],
      ['20:05', ['socks']],
    ]);
  });

  it('no visit after E gives no choices', () => {
    // Everything ends tomorrow morning.
    const ids = input.printers.map((p) => p.id);
    const none = farm(
      t('15:00'),
      [ANN, TOMORROW],
      Object.fromEntries(ids.map((id) => [id, busy(t('10:00', 1))])),
    );
    expect(endChoices(none, end)).toEqual([]);
  });
});

describe('shiftEndViews (spec 3, 6, without a scheduler)', () => {
  /** Ann works 09:00 to 18:00, maybe until 22:00, alone at the farm. */
  const ann = stretch('ann', t('09:00'), t('18:00'), t('22:00'));
  const open: ShiftEndGate = { closed: () => false };

  it('offers 18:00 and the visits that clear Mittens and Socks, and both depend on her answer', () => {
    const input = farm(t('15:00'), [ann, TOMORROW], {
      mittens: busy(t('18:30')),
      socks: busy(t('20:00')),
    });
    const [view] = shiftEndViews(input, open);
    expect(view?.choices.map((c) => [hhmm(c.until), c.printerIds])).toEqual([
      ['18:00', []],
      ['18:30', ['mittens']],
      ['20:00', ['socks']],
    ]);
    expect(view?.dependent).toEqual(['mittens', 'socks']);
  });

  it('offers nothing when no print ends between 18:00 and 22:00', () => {
    const input = farm(t('15:00'), [ann, TOMORROW], {
      mittens: busy(t('17:00')),
      socks: busy(t('23:00')),
    });
    expect(shiftEndViews(input, open)).toMatchObject([
      { userId: 'ann', choices: [], dependent: [] },
    ]);
  });

  it('leaves out a person whose question of the day is closed', () => {
    const input = farm(t('15:00'), [ann, TOMORROW], { mittens: busy(t('18:30')) });
    expect(shiftEndViews(input, { closed: (userId) => userId === 'ann' })).toEqual([]);
  });
});

describe('offShiftView (shift-end spec 9, notifications design 6)', () => {
  /** Every printer prints until tomorrow morning, so no visit falls this evening. */
  const quiet = (now: Date, presence: Presence[] = [], states = {}) => {
    const input = farm(now, presence);
    const all = Object.fromEntries(input.printers.map((p) => [p.id, busy(t('10:00', 1))]));
    return farm(now, presence, { ...all, ...states });
  };
  const bob = { userId: 'bob', locationId: 'farm' };

  it('Bob, with no schedule, clearing at 20:00 is offered the visit that clears Mittens at 20:45', () => {
    const view = offShiftView(quiet(t('20:00'), [], { mittens: busy(t('20:45')) }), bob);
    expect(view).toMatchObject({
      kind: 'off_shift',
      userId: 'bob',
      locationId: 'farm',
      earliestEnd: t('20:00'),
      latestEnd: t('00:00', 1),
      dependent: ['mittens'],
    });
    expect(view?.choices.map((c) => [hhmm(c.until), c.printerIds])).toEqual([
      ['20:45', ['mittens']],
    ]);
  });

  it('with no visit before midnight a clear at 19:40 offers 1 hour, 2 hours and 22:00', () => {
    const view = offShiftView(quiet(t('19:40')), bob);
    expect(view?.choices.map((c) => [hhmm(c.until), c.printerIds])).toEqual([
      ['20:40', []],
      ['21:40', []],
      ['22:00', []],
    ]);
    expect(view?.dependent).toEqual([]);
  });

  it('a clear inside his own presence asks nothing here', () => {
    const shift = stretch('bob', t('18:00'), t('22:00'));
    expect(offShiftView(quiet(t('20:00'), [shift]), bob)).toBeNull();
  });

  it('a clear in the hour before his shift starts is the start of the shift, not a question', () => {
    const shift = stretch('bob', t('20:30'), t('23:00'));
    expect(offShiftView(quiet(t('20:00'), [shift]), bob)).toBeNull();
  });

  it('his next presence at 21:00 is the latest he is offered', () => {
    const shift = stretch('bob', t('21:00'), t('23:00'));
    const view = offShiftView(quiet(t('19:40'), [shift]), bob);
    expect(view?.latestEnd).toEqual(t('21:00'));
    expect(view?.choices.map((c) => hhmm(c.until))).toEqual(['20:40']);
  });

  it('a clear at 23:30 has nothing left to offer before midnight', () => {
    expect(offShiftView(quiet(t('23:30')), bob)).toBeNull();
  });

  it('Ann on shift with a flexible end has the question of her shift instead', () => {
    expect(
      offShiftView(quiet(t('15:00'), [ANN]), { userId: 'ann', locationId: 'farm' }),
    ).toBeNull();
  });
});
