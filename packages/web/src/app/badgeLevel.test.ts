import { describe, expect, it } from 'vitest';
import { printer, TEST_NOW, visitPlan } from '../test/fixtures.ts';
import type { Visit } from './api.ts';
import { badgeLevel } from './badgeLevel.ts';

const at = (offsetS: number) => new Date(TEST_NOW.getTime() + offsetS * 1000).toISOString();

/** A visit that can go `canGoS` seconds from now and is called `shouldGoS` from now (null: never). */
function visit(canGoS: number, shouldGoS: number | null): Visit {
  return {
    canGoAt: at(canGoS),
    shouldGoAt: shouldGoS === null ? null : at(shouldGoS),
    printers: [],
  };
}

const level = (
  plan: ReturnType<typeof visitPlan> | undefined,
  printers: ReturnType<typeof printer>[] = [],
) => badgeLevel(printers, plan === undefined ? undefined : [plan], TEST_NOW);

describe('badgeLevel', () => {
  it('is quiet with no data', () => {
    expect(badgeLevel(undefined, undefined, TEST_NOW)).toBe('quiet');
  });

  it('is quiet while the can-go time is ten minutes away', () => {
    expect(level(visitPlan({ next: visit(600, 1200) }))).toBe('quiet');
  });

  it('can go once the can-go time has come, before the should-go time', () => {
    expect(level(visitPlan({ next: visit(-60, 1200) }))).toBe('canGo');
  });

  it('counts a can-go time within a minute as now, as the overview does', () => {
    expect(level(visitPlan({ next: visit(30, 1200) }))).toBe('canGo');
  });

  it('is time to go within a minute before the should-go time and long after it', () => {
    expect(level(visitPlan({ next: visit(-600, 30) }))).toBe('timeToGo');
    expect(level(visitPlan({ next: visit(-900, -300) }))).toBe('timeToGo');
  });

  it('takes the most urgent of several locations', () => {
    const plans = [
      visitPlan({ next: visit(-60, 1200) }),
      visitPlan({ next: visit(-900, -300) }),
      visitPlan(),
    ];
    expect(badgeLevel([], plans, TEST_NOW)).toBe('timeToGo');
    expect(badgeLevel([], plans.slice(0, 1), TEST_NOW)).toBe('canGo');
    expect(badgeLevel([], [visitPlan(), visitPlan()], TEST_NOW)).toBe('quiet');
  });

  it('stays can-go during a clearing hold, which calls nobody', () => {
    expect(level(visitPlan({ next: visit(-60, null), onHold: true }))).toBe('canGo');
  });

  it('is trouble for a printer in error, whatever the visit says', () => {
    const whiskers = printer({ name: 'Whiskers', state: 'error' });
    expect(level(visitPlan(), [whiskers])).toBe('trouble');
    expect(level(visitPlan({ next: visit(-900, -300) }), [whiskers])).toBe('trouble');
  });

  it('does not call a printer in error that is out of service trouble', () => {
    const socks = printer({ name: 'Socks', state: 'error', mode: 'out_of_service' });
    expect(level(visitPlan(), [socks])).toBe('quiet');
  });

  it('does not call a latched check trouble', () => {
    const tiger = printer({
      name: 'Tiger',
      state: 'awaiting_clear',
      needsCheck: { reason: 'print_failed' },
    });
    expect(level(visitPlan({ next: visit(-60, 1200) }), [tiger])).toBe('canGo');
  });
});
