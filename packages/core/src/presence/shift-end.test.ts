import { describe, expect, it } from 'vitest';
import { exampleTime, workedExample } from '../scheduler/fixtures/worked-example.ts';
import type {
  Decision,
  SchedulerInput,
  SchedulerPrinterState,
  StartDecision,
} from '../scheduler/model.ts';
import type { Presence } from './model.ts';
import { type DecideFn, endChoices, endDependence, openEnds, withEnd } from './shift-end.ts';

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

const start = (printerId: string, plateId: string, endsAt: Date): Decision =>
  ({ printerId, kind: 'start', chosen: { plateId, endsAt } }) as unknown as StartDecision;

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

describe('endDependence (spec 4.1)', () => {
  const input = farm(t('14:10'), [ANN, TOMORROW]);
  const [end] = openEnds(input);
  if (end === undefined) throw new Error('no open end');
  /** Mittens gets a 4-hour plate when Ann stays, the long night plate when she leaves at 18:00. */
  const decideFn: DecideFn = (i) =>
    i.presence.some((p) => p.from.getTime() === t('09:00').getTime() && p.to >= t('23:00'))
      ? [start('mittens', 'handles', t('17:25')), start('socks', 'mice', t('15:40'))]
      : [start('mittens', 'post', t('00:10', 1)), start('socks', 'mice', t('15:40'))];

  it('Mittens cleared at 14:10 depends on her end, Socks does not', () => {
    expect(endDependence(input, end, decideFn(input), decideFn)).toEqual(['mittens']);
  });

  it('nothing ready depends on nothing', () => {
    expect(endDependence(input, end, [], () => [])).toEqual([]);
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
  };
  const input = farm(t('15:00'), [ANN, TOMORROW], states);
  const [end] = openEnds(input);
  if (end === undefined) throw new Error('no open end');
  const mittensLate: DecideFn = () => [start('mittens', 'post', t('22:36'))];

  it('Ann sees 18:00, 18:40, 19:20, 19:50 and 22:40', () => {
    const choices = endChoices(input, end, mittensLate);
    expect(choices.map((c) => hhmm(c.until))).toEqual([
      '18:00',
      '18:40',
      '19:20',
      '19:50',
      '22:40',
    ]);
    expect(choices[2]?.printerIds.sort()).toEqual(['ginger', 'nala']);
  });

  it('the plan is made with her staying until the latest end', () => {
    let seen: Date | undefined;
    endChoices(input, end, (i) => {
      seen = i.presence.find((p) => p.userId === 'ann')?.to;
      return [];
    });
    expect(seen).toEqual(t('23:00'));
  });

  it('no visit after E gives no choices', () => {
    // Everything ends tomorrow morning, and Mittens gets nothing.
    const ids = input.printers.map((p) => p.id);
    const none = farm(
      t('15:00'),
      [ANN, TOMORROW],
      Object.fromEntries(ids.map((id) => [id, busy(t('10:00', 1))])),
    );
    expect(endChoices(none, end, () => [])).toEqual([]);
  });
});
