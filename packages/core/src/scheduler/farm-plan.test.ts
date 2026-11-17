import { describe, expect, it } from 'vitest';
import { busyEnd, decide } from './decide.ts';
import { explain } from './explain.ts';
import { farmPlan, partsPerHour } from './farm-plan.ts';
import { dayFarm, MOUSE_X1, MOUSE_X3 } from './fixtures/day-farm.ts';
import { CLIP_HANDLE, CLIP_X5, morningFarm } from './fixtures/morning-farm.ts';
import { exampleTime } from './fixtures/worked-example.ts';
import type { Decision, Option, SchedulerInput, StartDecision } from './model.ts';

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
    // The plate of three makes more mice per hour than the plate of one it replaces (18.9).
    const luna = input.printers[0] as SchedulerInput['printers'][0];
    const own = start(decide(input, { farmPlan: false })[0]).chosen;
    expect(partsPerHour(start(decisions[0]).chosen, luna, input)).toBeGreaterThan(
      partsPerHour(own, luna, input),
    );
    const lines = explain(decisions[0] as Decision, input, time);
    const note = start(decisions[0]).farmPlan;
    expect(lines).toContain(
      `chosen for the farm as a whole over Laser mouse x1: 0 visits until ${time(note?.until as Date)} instead of 2`,
    );
  });

  it('gives every printer that starts the plate of the plan, also one it did not move', () => {
    // Oscar is ready too, with the small bed's plate of three as its only work: nothing to move.
    // Once the large beds took their plates from the demand, its own choice may change; the plan
    // that was played keeps it where it was.
    const input = farm(45);
    input.printers = input.printers.map((p) =>
      p.id === 'oscar' ? { ...p, state: { kind: 'ready' } } : p,
    );
    const preferred: Array<ReadonlyMap<string, string> | undefined> = [];
    const engine = {
      decideEach: (i: SchedulerInput, options: Parameters<typeof decide>[1] = {}) => {
        preferred.push(options.prefer);
        return decide(i, { ...options, farmPlan: false });
      },
      busyEnd,
    };
    const base = decide(input, { farmPlan: false });
    const alternatives = new Map(
      base.flatMap((d): Array<[string, Option[]]> => {
        if (d.kind !== 'start' || d.printerId === 'oscar') return [];
        return [[d.printerId, [d.chosen, ...d.passedOver.map((p) => p.option)]]];
      }),
    );
    farmPlan(input, {}, base, alternatives, engine);
    expect(preferred.at(-1)?.get('oscar')).toBe(
      start(base.find((d) => d.printerId === 'oscar')).chosen.plateId,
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

describe('the morning of 17 November (scheduler spec 18.9)', () => {
  const luna = (decisions: Decision[]) => start(decisions.find((d) => d.printerId === 'luna'));

  it('Luna alone picks the plate of five clips', () => {
    expect(luna(decide(morningFarm(), { farmPlan: false })).chosen.plateId).toBe(CLIP_X5.id);
  });

  it('counts parts per hour over pre-heat, print, cooling and the longest clear', () => {
    const input = morningFarm();
    const own = luna(decide(input, { farmPlan: false }));
    const printer = input.printers.find((p) => p.id === 'luna') as SchedulerInput['printers'][0];
    const handle = own.passedOver.find((p) => p.option.plateId === CLIP_HANDLE.id)?.option;
    // Five clips in 10 + 50 + 1.5 minutes, a clip and a handle in 10 + 16 + 1.5.
    expect(partsPerHour(own.chosen, printer, input)).toBeCloseTo(300 / 61.5);
    expect(partsPerHour(handle as Option, printer, input)).toBeCloseTo(120 / 27.5);
  });

  it('counts the parts a plate makes, whatever the order still lacks', () => {
    // One mouse is left: the plate of three still makes three, in 10 + 380 minutes.
    const input = dayFarm({ mice: 1, visitCostMin: 45 });
    const decision = start(decide(input, { farmPlan: false })[0]);
    const x3 = [decision.chosen, ...decision.passedOver.map((p) => p.option)].find(
      (o) => o.plateId === MOUSE_X3.id,
    ) as Option;
    const printer = input.printers[0] as SchedulerInput['printers'][0];
    expect(partsPerHour(x3, printer, input)).toBeCloseTo(180 / 390);
  });

  it('the farm keeps the plate of five instead of a clip and a handle', () => {
    const decision = luna(decide(morningFarm()));
    expect(decision.chosen.plateId).toBe(CLIP_X5.id);
    expect(decision.rule).not.toBe('farm_plan');
    expect(decision.farmPlan).toBeNull();
  });

  it('plays the printers that wait to be cleared forward, and their plates share visits', () => {
    // Oscar has half an hour left. Whiskers clears Mittens, Tiger, Simba and Nala on this walk,
    // and they start plates of five that end with Luna's. Luna alone picks the clip and handle,
    // whose plate after it ends with theirs too; the farm counts no visit for either plan and
    // takes the plate of five for the idle time it saves.
    const input = morningFarm();
    const oscar = input.printers.find((p) => p.id === 'oscar') as SchedulerInput['printers'][0];
    oscar.state = {
      ...oscar.state,
      endsAt: new Date(input.now.getTime() + 30 * 60_000),
    } as typeof oscar.state;
    expect(luna(decide(input, { farmPlan: false })).chosen.plateId).toBe(CLIP_HANDLE.id);
    const decision = luna(decide(input));
    expect(decision.chosen.plateId).toBe(CLIP_X5.id);
    expect(decision.farmPlan).toMatchObject({ visits: 0, visitsBefore: 0 });
  });

  it("compares the plans over the printers' own span, not up to the first visit", () => {
    const input = morningFarm();
    const oscar = input.printers.find((p) => p.id === 'oscar') as SchedulerInput['printers'][0];
    oscar.state = {
      ...oscar.state,
      endsAt: new Date(input.now.getTime() + 30 * 60_000),
    } as typeof oscar.state;
    const own = luna(decide(input, { farmPlan: false })).chosen;
    const { farmPlan } = luna(decide(input));
    expect(farmPlan?.until.getTime()).toBeGreaterThanOrEqual(own.spanEndsAt?.getTime() ?? Infinity);
  });
});
