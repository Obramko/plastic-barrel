import { describe, expect, it } from 'vitest';
import { decide } from './decide.ts';
import { explain } from './explain.ts';
import { dayFarm, LARGE_BED, MOUSE_X1 } from './fixtures/day-farm.ts';
import { anyColour, oneSlot } from './fixtures/filament.ts';
import type { Decision, Option, SchedulerInput, SchedulerPlate, StartDecision } from './model.ts';

const MIN = 60;
const start = (decision: Decision | undefined) => decision as StartDecision;
const optionOf = (decision: Decision | undefined, plateId: string): Option | undefined => {
  const d = start(decision);
  return [d.chosen, ...d.passedOver.map((entry) => entry.option)].find(
    (o) => o.plateId === plateId,
  );
};
const time = (at: Date) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Paris',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at);

/** The day farm with Luna alone ready; Oscar prints until 17:50. */
function luna(options: { mice: number; visitCostMin?: number }): SchedulerInput {
  const input = dayFarm(options);
  return { ...input, printers: input.printers.filter((p) => p.id === 'luna' || p.id === 'oscar') };
}

describe('the price of a visit (scheduler spec 18.2, 18.3)', () => {
  it('three pre-heats cost more than the wait, so the plate of three wins even when visits are free', () => {
    // Three plates of one end 13:15, 15:30 and 17:45 and idle 5 minutes; the plate of three ends
    // 17:30 and waits 20 for the visit Oscar needs at 17:50. The plates of one heat the bed three
    // times: 20 minutes more for the same three mice (scheduler spec 18.10).
    const [decision] = decide(luna({ mice: 3 }));
    expect(start(decision).chosen.visitCostS).toBe(0);
    const chosen = start(decision).chosen;
    const x1 = optionOf(decision, 'mouse-x1') as Option;
    expect(chosen.plateId).toBe('mouse-x3');
    expect(x1.costS).toBeLessThan(chosen.costS);
    expect(x1.setupS - chosen.setupS).toBe(20 * MIN);
  });

  it('a plate that ends into a visit the farm already needs adds none', () => {
    const [decision] = decide(luna({ mice: 3, visitCostMin: 60 }));
    const chosen = start(decision).chosen;
    expect(chosen.plateId).toBe('mouse-x3');
    expect(time(chosen.endsAt)).toBe('17:30');
    expect(chosen.clearAt === null ? null : time(chosen.clearAt)).toBe('17:50');
    // Its own visit is Oscar's.
    const x1 = optionOf(decision, 'mouse-x1');
    expect((x1?.addedVisits ?? 0) - chosen.addedVisits).toBe(2);
    expect((x1?.visitCostS ?? 0) - chosen.visitCostS).toBe(2 * 60 * MIN);
  });

  it('a plate that nothing else ends with pays for its own visit', () => {
    const input = luna({ mice: 3, visitCostMin: 60 });
    const alone = { ...input, printers: input.printers.filter((p) => p.id === 'luna') };
    const [decision] = decide(alone, { lookahead: false });
    expect(optionOf(decision, 'mouse-x1')?.addedVisits).toBe(1);
    expect(optionOf(decision, 'mouse-x1')?.visitCostS).toBe(60 * MIN);
    const [withOscar] = decide(input, { lookahead: false });
    expect(optionOf(withOscar, 'mouse-x3')?.addedVisits).toBe(0);
  });

  it("the price is the person's own when they set one", () => {
    const input = luna({ mice: 3, visitCostMin: 60 });
    expect(optionOf(decide(input)[0], 'mouse-x1')?.visitCostS).toBe(2 * 60 * MIN);
    const [decision] = decide({
      ...input,
      people: { whiskers: { name: 'Whiskers', visitCostS: 0 } },
    });
    expect(optionOf(decision, 'mouse-x1')?.visitCostS).toBe(0);
  });

  it('a visit never makes priority give way', () => {
    // Wand handles rank above the mice. A handle plate ends 13:15 and needs a visit of its own;
    // the mice plate would end into Oscar's. Three hours a visit would clear N, idle time does not.
    const handle: SchedulerPlate = {
      ...MOUSE_X1,
      id: 'handle',
      versionId: 'handle-v1',
      name: 'Wand handle',
      profileId: LARGE_BED,
      yields: { handle: 1 },
      ...oneSlot({ handle: 1 }, 100),
    };
    const input = luna({ mice: 3, visitCostMin: 180 });
    const [decision] = decide({
      ...input,
      plates: [...input.plates, handle],
      orders: [
        {
          id: 'wands',
          name: 'Cat wands',
          queueId: 'toys',
          priority: 1,
          deadline: null,
          standing: false,
          runoutIdleMaxS: null,
          demand: anyColour({ handle: 1 }),
        },
        ...input.orders.map((order) => (order.id === 'mice' ? { ...order, priority: 2 } : order)),
      ],
    });
    expect(start(decision).chosen.plateId).toBe('handle');
    expect(start(decision).rule).toBe('priority');
  });

  it('says why a plate with less idle time lost', () => {
    const input = luna({ mice: 3, visitCostMin: 60 });
    const [decision] = decide(input);
    const lines = explain(decision as Decision, input, time);
    expect(lines).toContain(
      'passed over Laser mouse x1 (Laser mice, priority 1.1): it would idle 15 min less but add 2 more visits and spend 20 min more on pre-heat, start mesh and cooling',
    );
  });
});
