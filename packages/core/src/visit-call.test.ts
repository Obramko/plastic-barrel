import { describe, expect, it } from 'vitest';
import type { FarmAction } from './farm-action.ts';
import type { PrinterView } from './hooks.ts';
import type { Visit, VisitPlan, VisitPrinter } from './visit.ts';
import { callAt, firstWave, mayPostpone, nextNear, visitMessageState } from './visit-call.ts';

const at = (hhmm: string) => new Date(`2026-11-17T${hhmm}:00Z`);
const MIN = 60;

function ready(name: string, hhmm: string): VisitPrinter {
  return { printer: { id: name, name } as PrinterView, readyAt: at(hhmm), action: 'clear' };
}

function plan(printers: VisitPrinter[], shouldGoAt: Date | null = at('10:50')): VisitPlan {
  const next: Visit = { canGoAt: printers[0]?.readyAt ?? at('10:00'), shouldGoAt, printers };
  return { next, after: null, idleWithinAllowance: [], blocked: [] };
}

const FOUR = [
  ready('Mittens', '10:34'),
  ready('Socks', '10:38'),
  ready('Tiger', '10:40'),
  ready('Luna', '10:50'),
];
const options = { gatherS: 5 * MIN, intervalS: 0, idleAllowance: 0, lastVisitAt: null };

describe('callAt (notifications design 5.2)', () => {
  it('Mittens, Socks and Tiger ready at 10:40 and nothing else before 10:45 call at 10:40 though Luna ends at 10:50', () => {
    expect(callAt(plan(FOUR), options)).toEqual(at('10:40'));
  });

  it('a printer ready at 10:43 moves the call to 10:43', () => {
    const later = [...FOUR.slice(0, 3), ready('Ginger', '10:43'), FOUR[3] as VisitPrinter];
    expect(callAt(plan(later), options)).toEqual(at('10:43'));
  });

  it('the call keeps the minimum interval after the last visit', () => {
    expect(
      callAt(plan(FOUR), { ...options, intervalS: 60 * MIN, lastVisitAt: at('09:50') }),
    ).toEqual(at('10:50'));
  });

  it('is never later than the should-go time', () => {
    expect(callAt(plan(FOUR, at('10:39')), options)).toEqual(at('10:39'));
  });

  it('the idle allowance keeps a lone printer quiet', () => {
    expect(callAt(plan([ready('Mittens', '10:34')], null), options)).toBeNull();
    // With an allowance of one, Mittens alone does not call; the first two do.
    const two = [ready('Mittens', '10:34'), ready('Socks', '10:36')];
    expect(callAt(plan(two), { ...options, idleAllowance: 1 })).toEqual(at('10:36'));
  });

  it('calls nothing without a next visit', () => {
    expect(callAt({ next: null, after: null, idleWithinAllowance: [], blocked: [] }, options)).toBe(
      null,
    );
  });
});

describe('nextNear (notifications design 5.3)', () => {
  const called = ['Mittens', 'Socks', 'Tiger'];

  it('Luna ready at 10:50 is near a call at 10:40', () => {
    expect(nextNear(plan(FOUR), at('10:40'), 15 * MIN, called)).toEqual({
      at: at('10:50'),
      printerIds: ['Luna'],
    });
  });

  it('a printer ready 20 minutes later is not near', () => {
    const far = [...FOUR.slice(0, 3), ready('Luna', '11:00')];
    expect(nextNear(plan(far), at('10:40'), 15 * MIN, called)).toBeNull();
  });

  it('looks into the visit after the next one too', () => {
    const p = plan(FOUR.slice(0, 3));
    p.after = { canGoAt: at('10:52'), shouldGoAt: at('10:52'), printers: [ready('Luna', '10:52')] };
    expect(nextNear(p, at('10:40'), 15 * MIN, called)?.printerIds).toEqual(['Luna']);
  });
});

describe('mayPostpone (notifications design 5.3)', () => {
  it('postponing is refused once the oldest plate waited longer than the interval', () => {
    expect(mayPostpone(at('10:34'), at('10:40'), 30 * MIN)).toBe(true);
    expect(mayPostpone(at('10:34'), at('11:05'), 30 * MIN)).toBe(false);
  });

  it('with no interval a visit is never put off', () => {
    expect(mayPostpone(at('10:34'), at('10:40'), 0)).toBe(false);
  });
});

describe('firstWave (notifications design 5.4)', () => {
  const action = (userId: string | null, hhmm: string): FarmAction => ({
    id: `${userId}-${hhmm}`,
    kind: 'plate_cleared',
    printerId: 'Mittens',
    printerName: 'Mittens',
    locationId: 'farm',
    runId: null,
    userId,
    via: 'bot',
    at: at(hhmm),
  });

  it('Ann, who cleared twice this morning, is the first wave', () => {
    expect(
      firstWave(['u-ann', 'u-bob'], [action('u-bob', '08:10'), action('u-ann', '09:30')]),
    ).toEqual(['u-ann']);
  });

  it('with no visit today everyone on site is the first wave', () => {
    expect(firstWave(['u-ann', 'u-bob'], [])).toEqual(['u-ann', 'u-bob']);
  });

  it('someone who left counts for nothing', () => {
    expect(firstWave(['u-bob'], [action('u-ann', '09:30'), action(null, '09:40')])).toEqual([
      'u-bob',
    ]);
  });
});

describe('visitMessageState (notifications design 5.1)', () => {
  const way = (kind: 'going' | 'postponed') => ({ kind });

  it('follows the call, the answer and the end', () => {
    const none = { calledAt: null, answer: null, doneAt: null, nobodyGoing: false };
    expect(visitMessageState(none)).toBe('planned');
    expect(visitMessageState({ ...none, calledAt: at('10:40') })).toBe('time_to_go');
    expect(visitMessageState({ ...none, calledAt: at('10:40'), answer: way('going') })).toBe(
      'on_the_way',
    );
    expect(visitMessageState({ ...none, calledAt: at('10:40'), answer: way('postponed') })).toBe(
      'postponed',
    );
    expect(visitMessageState({ ...none, calledAt: at('10:40'), nobodyGoing: true })).toBe(
      'nobody_going',
    );
    expect(
      visitMessageState({
        ...none,
        calledAt: at('10:40'),
        doneAt: at('11:06'),
        answer: way('going'),
      }),
    ).toBe('done');
  });
});
