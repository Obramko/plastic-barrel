import { describe, expect, it } from 'vitest';
import { decide } from './decide.ts';
import { explain } from './explain.ts';
import { dayFarm, MOUSE_X1, MOUSE_X3 } from './fixtures/day-farm.ts';
import { exampleTime } from './fixtures/worked-example.ts';
import type { Decision, SchedulerInput, StartDecision } from './model.ts';

const start = (decision: Decision | undefined) => decision as StartDecision;
const time = (at: Date) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Paris',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at);
const plates = (decisions: Decision[]) =>
  Object.fromEntries(decisions.map((d) => [d.printerId, start(d).chosen.plateId]));

/**
 * Nine mice are left besides Oscar's, so three plates of three on the large beds finish the order
 * by 17:30, into the visit Oscar needs at 17:50.
 */
const farm = (visitCostMin?: number): SchedulerInput =>
  dayFarm({ mice: 9, ...(visitCostMin === undefined ? {} : { visitCostMin }) });

describe('the farm plan (scheduler spec 18.4)', () => {
  it('each printer alone counts the whole order for itself and starts a short plate', () => {
    // "A plate of one now, three more by 19:45, three more for the night": seven mice, which one
    // printer could print. Three printers count them at once, and only nine are left.
    const decisions = decide(farm(45), { farmPlan: false });
    expect(plates(decisions)).toEqual({
      luna: 'mouse-x1',
      mittens: 'mouse-x1',
      tiger: 'mouse-x1',
    });
  });

  it('the farm as a whole takes the plates of three and one visit', () => {
    const input = farm(45);
    const decisions = decide(input);
    expect(plates(decisions)).toEqual({
      luna: 'mouse-x3',
      mittens: 'mouse-x3',
      tiger: 'mouse-x3',
    });
    for (const decision of decisions) {
      const { rule, farmPlan } = start(decision);
      expect(rule).toBe('farm_plan');
      expect(farmPlan?.plateId).toBe(MOUSE_X1.id);
      expect(farmPlan?.savedS).toBeGreaterThan(0);
      expect(farmPlan?.visits).toBeLessThan(farmPlan?.visitsBefore ?? 0);
    }
    const lines = explain(decisions[0] as Decision, input, time);
    const note = start(decisions[0]).farmPlan;
    expect(lines).toContain(
      `chosen for the farm as a whole over Laser mouse x1: 0 visits until ${time(note?.until as Date)} instead of 2`,
    );
  });

  it('is skipped while visits are free', () => {
    const decisions = decide(farm());
    expect(decisions.map((d) => start(d).rule)).not.toContain('farm_plan');
    expect(decisions.every((d) => start(d).farmPlan === null)).toBe(true);
  });

  it('a printer whose own pick already fits the plan keeps its rule', () => {
    // Luna alone: the plate of three ends into Oscar's visit, and the farm step has nothing to add.
    const input = farm(60);
    const [decision] = decide({
      ...input,
      printers: input.printers.filter((p) => p.id === 'luna' || p.id === 'oscar'),
      orders: input.orders.map((o) =>
        o.id === 'mice' ? { ...o, demand: o.demand.map((d) => ({ ...d, count: 3 })) } : o,
      ),
    });
    expect(start(decision).chosen.plateId).toBe(MOUSE_X3.id);
    expect(start(decision).rule).toBe('priority');
    expect(start(decision).farmPlan).toBeNull();
  });

  it('leaves a plate frozen by a confirmation where it is', () => {
    const input = farm(45);
    const alone = decide(input, { farmPlan: false }).find((d) => d.printerId === 'luna');
    const own = start(alone).chosen;
    expect(own.plateId).toBe(MOUSE_X1.id);
    const decisions = decide({
      ...input,
      printers: input.printers.map((p) =>
        p.id === 'luna'
          ? {
              ...p,
              state: {
                kind: 'reserved',
                plateId: own.plateId,
                orderId: own.orderId,
                allocation: own.allocation,
                heatAt: own.heatAt,
                printAt: own.printAt,
                endsAt: own.endsAt,
                awaitsConfirmation: false,
                confirmedAt: exampleTime('10:59'),
                preheatSentAt: null,
              },
            }
          : p,
      ),
    });
    expect(plates(decisions).luna).toBe(MOUSE_X1.id);
    expect(start(decisions.find((d) => d.printerId === 'luna')).rule).not.toBe('farm_plan');
  });

  it('takes a reserved plate away only for the minimum saving', () => {
    // Every large bed holds a reservation for the plate of three, as the last run planned. The
    // printers' own picks are plates of one again; the farm step keeps the plan.
    const first = decide(farm(45));
    const input = farm(45);
    const reserved: SchedulerInput = {
      ...input,
      now: exampleTime('11:01'),
      printers: input.printers.map((p) => {
        const mine = first.find((d) => d.printerId === p.id);
        if (mine === undefined) return p;
        const { chosen } = start(mine);
        return {
          ...p,
          state: {
            kind: 'reserved',
            plateId: chosen.plateId,
            orderId: chosen.orderId,
            allocation: chosen.allocation,
            heatAt: chosen.heatAt,
            printAt: chosen.printAt,
            endsAt: chosen.endsAt,
            awaitsConfirmation: false,
            confirmedAt: null,
            preheatSentAt: null,
          },
        };
      }),
    };
    const again = decide(reserved);
    expect(plates(again)).toEqual({ luna: 'mouse-x3', mittens: 'mouse-x3', tiger: 'mouse-x3' });
    expect(again.every((d) => start(d).replaces === null)).toBe(true);
  });
});
