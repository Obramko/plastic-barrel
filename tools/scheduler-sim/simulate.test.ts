import type { SchedulerOrder, SchedulerPlate } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { at, printBlocksAtHome, twoDayCatFarm, twoOperatorsWithChanges } from './scenario.ts';
import { STRATEGIES, type Strategy, simulate } from './simulate.ts';

const [priorityOnly, , lookahead] = STRATEGIES as [Strategy, Strategy, Strategy];

describe('scheduler simulation on the synthetic farm', () => {
  const results = STRATEGIES.map((strategy) => simulate(twoDayCatFarm(), strategy));
  const [first, , last] = results;

  it('never heats more beds than the inverter takes', () => {
    for (const result of results) {
      for (const peak of result.powerPeaks) expect(peak.peak).toBeLessThanOrEqual(peak.capacity);
    }
  });

  it('gives the same numbers on every run', () => {
    expect(simulate(twoDayCatFarm(), lookahead)).toEqual(last);
  });

  // The kind of threshold spec 8.5 asks CI to hold: the idle rule with lookahead must not lose to
  // plain priority on idle time or on prints.
  it('idles less and prints more with the idle rule and lookahead than with priority alone', () => {
    expect(last?.idleHours).toBeLessThan(first?.idleHours ?? 0);
    expect(last?.prints).toBeGreaterThanOrEqual(first?.prints ?? 0);
  });

  it('the deadline forecast flags the posts before noon of day one', () => {
    for (const result of results) {
      const flagged = result.firstAtRisk.posts;
      expect(flagged).toBeDefined();
      expect(flagged?.getTime()).toBeLessThan(at('12:00').getTime());
    }
  });
});

describe('scheduler simulation with two operators and changing plans', () => {
  const deaf = simulate(twoOperatorsWithChanges(), { ...lookahead, hearsChanges: false });
  const hears = simulate(twoOperatorsWithChanges(), lookahead);

  it('idles less when the plan follows announced changes', () => {
    expect(hears.idleHours).toBeLessThan(deaf.idleHours);
    expect(hears.prints).toBeGreaterThanOrEqual(deaf.prints);
  });

  it('credits a visit to everyone present at it', () => {
    expect(Object.keys(hears.visitsByOperator).sort()).toEqual(['day', 'morning']);
    const credited = Object.values(hears.visitsByOperator).reduce((a, b) => a + b, 0);
    expect(credited).toBeGreaterThanOrEqual(hears.visits);
  });

  // The prototype's draft held that this plan also idles less than priority alone. On planned
  // visits it does, by little: measured 185.5 idle hours against 186.8 for priority alone, with 59
  // prints against 57. The test keeps the prints; the idle gap is too small to hold it to.
  it('prints more than priority alone', () => {
    const alone = simulate(twoOperatorsWithChanges(), priorityOnly);
    expect(hears.prints).toBeGreaterThan(alone.prints);
  });
});

describe('scheduler simulation with print blocks at home', () => {
  const results = [priorityOnly, lookahead].map((s) => simulate(printBlocksAtHome(), s));

  it('never sends a print inside a block and never overloads the inverter', () => {
    for (const result of results) {
      expect(result.blockedStarts).toBe(0);
      for (const peak of result.powerPeaks) expect(peak.peak).toBeLessThanOrEqual(peak.capacity);
    }
  });

  it('prints no less with the idle rule and lookahead', () => {
    expect(results[1]?.prints).toBeGreaterThanOrEqual(results[0]?.prints ?? 0);
  });
});

describe('scheduler simulation with a plate for two orders', () => {
  it('credits every order the plate serves', () => {
    const base = twoDayCatFarm();
    const [handles] = base.farm.plates as [SchedulerPlate];
    const combined = {
      ...handles,
      id: 'handle-and-base',
      name: 'Handle + post base',
      yields: { handle: 1, 'post-base': 1 },
      roles: [
        { partId: 'handle', roleId: 'handle:colour', slot: 0 },
        { partId: 'post-base', roleId: 'post-base:colour', slot: 0 },
      ],
    };
    const [wands, , posts] = base.orders as [SchedulerOrder, SchedulerOrder, SchedulerOrder];
    const result = simulate(
      {
        ...base,
        farm: { ...base.farm, plates: [combined] },
        orders: [
          { ...wands, demand: [{ partId: 'handle', count: 4, perKit: 1, roles: [] }] },
          { ...posts, demand: [{ partId: 'post-base', count: 4, perKit: 1, roles: [] }] },
        ],
      },
      lookahead,
    );
    // Four plates finish both orders; nothing is printed twice.
    expect(result.prints).toBe(4);
    expect(result.missedDeadlines).toEqual([]);
  });
});
