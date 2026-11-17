import { describe, expect, it } from 'vitest';
import { decide } from './decide.ts';
import { explain } from './explain.ts';
import { partsPerHour, setupS } from './farm-plan.ts';
import { wandMorning } from './fixtures/wand-morning.ts';
import type { Decision, Option, SchedulerInput, SchedulerPrinter, StartDecision } from './model.ts';

const MIN = 60;
const start = (decision: Decision | undefined) => decision as StartDecision;
const plates = (decisions: Decision[]) =>
  Object.fromEntries(
    decisions.flatMap((d) => (d.kind === 'start' ? [[d.printerId, d.chosen.plateId]] : [])),
  );
const time = (at: Date) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Paris',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at);

/**
 * Every start whose plate makes fewer parts per hour than a plate that ranks level with it: the
 * same priority and the same balanced kits key (scheduler spec 18.9).
 */
function fewerPartsPerHour(input: SchedulerInput, decisions: Decision[]): string[] {
  return decisions.flatMap((decision) => {
    if (decision.kind !== 'start') return [];
    const printer = input.printers.find((p) => p.id === decision.printerId) as SchedulerPrinter;
    const pph = (o: Option) => partsPerHour(o, printer, input);
    const better = decision.passedOver.filter(
      (entry) =>
        entry.reason === 'same_priority' &&
        entry.option.kitsShort === decision.chosen.kitsShort &&
        pph(entry.option) > pph(decision.chosen) + 1e-3,
    );
    return better.map(
      (entry) => `${decision.printerId}: ${decision.chosen.plateId} < ${entry.option.plateId}`,
    );
  });
}

describe('pre-heat, start mesh and cooling count in the cost (scheduler spec 18.10)', () => {
  it('count for the part of each step before the end of the span', () => {
    const printer = { preheatS: 10 * MIN, startMeshS: 3 * MIN, coolingS: 2 * MIN };
    const heatAt = new Date(Date.UTC(2026, 10, 5, 9));
    const at = (min: number) => new Date(heatAt.getTime() + min * MIN * 1000);
    const plate = { heatAt, printAt: at(10), endsAt: at(60) };
    const of = (untilMin: number | null) =>
      setupS(printer as SchedulerPrinter, plate, untilMin === null ? null : at(untilMin).getTime());
    expect(of(null)).toBe(15 * MIN);
    expect(of(4)).toBe(4 * MIN);
    expect(of(11)).toBe(11 * MIN);
    expect(of(61)).toBe(14 * MIN);
    expect(of(90)).toBe(15 * MIN);
  });
});

describe('the morning of 17 November as the farm saw it (scheduler spec 18.9, 18.10)', () => {
  it('at 10:00 Luna takes five feather clips and Mittens ten wand handles, not a clip and a handle each', () => {
    const decisions = decide(wandMorning('10:00'));
    expect(plates(decisions)).toEqual({
      abby: 'clip-x5-small',
      bella: 'clip-x5-small',
      coco: 'clip-x5-small',
      daisy: 'handle-x10-closed',
      felix: 'clip-x5-closed',
      luna: 'clip-x5-wide',
      mittens: 'handle-x10-wide',
    });
  });

  it('at 10:00 no printer takes a plate with fewer parts per hour than a level one, alone or as a farm', () => {
    const input = wandMorning('10:00');
    expect(fewerPartsPerHour(input, decide(input, { farmPlan: false }))).toEqual([]);
    expect(fewerPartsPerHour(input, decide(input))).toEqual([]);
  });

  it('at 08:23 Mittens takes the plate of five clips', () => {
    const input = wandMorning('08:23');
    const decisions = decide(input);
    expect(plates(decisions)).toEqual({ mittens: 'clip-x5-wide' });
    expect(fewerPartsPerHour(input, decide(input, { farmPlan: false }))).toEqual([]);
    expect(fewerPartsPerHour(input, decisions)).toEqual([]);
  });

  it('the clip and handle idles 3 minutes less, but heats the bed once more in the same hours', () => {
    const input = wandMorning('10:00');
    const luna = start(decide(input, { farmPlan: false }).find((d) => d.printerId === 'luna'));
    const both = luna.passedOver.find((p) => p.option.plateId === 'clip-handle-wide')
      ?.option as Option;
    expect(luna.chosen.plateId).toBe('clip-x5-wide');
    expect(luna.chosen.costS - both.costS).toBeCloseTo(3 * MIN, -2);
    // Ten minutes of pre-heat and three of start mesh: one plate more in the span.
    expect(both.setupS - luna.chosen.setupS).toBe(13 * MIN);
    expect(both.addedVisits).toBe(luna.chosen.addedVisits);
    expect(explain(luna, input, time)).toContain(
      'passed over Feather clip x1, wand handle x1 (wide bed) (Cat wand toys, priority 1.1): it would idle 2 min less but spend 13 min more on pre-heat, start mesh and cooling',
    );
  });

  it('names every plate of the same priority it passed over and why', () => {
    const input = wandMorning('10:00');
    const decisions = decide(input);
    for (const decision of decisions) {
      const level = start(decision).passedOver.filter((p) => p.reason === 'same_priority');
      const lines = explain(decision, input, time).filter((l) => l.startsWith('passed over '));
      expect(lines).toHaveLength(level.length);
    }
    // Daisy chooses after Abby, Bella and Coco took fifteen clips: more kits now lack a handle.
    const daisy = decisions.find((d) => d.printerId === 'daisy') as Decision;
    expect(start(daisy).chosen.plateId).toBe('handle-x10-closed');
    expect(explain(daisy, input, time)).toContain(
      "passed over Feather clip x5 (closed bed) (Cat wand toys, priority 1.1): balanced kits rank first: its parts are 33 kits short, the chosen plate's 37",
    );
  });
});
