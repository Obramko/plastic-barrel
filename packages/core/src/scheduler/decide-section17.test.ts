import { describe, expect, it } from 'vitest';
import type { Presence } from '../presence/model.ts';
import { decide } from './decide.ts';
import { explain } from './explain.ts';
import { anyColour, oneSlot } from './fixtures/filament.ts';
import { exampleTime, HANDLES, POST, workedExample } from './fixtures/worked-example.ts';
import type { Decision, Option, SchedulerInput, SchedulerPlate, StartDecision } from './model.ts';

const MIN = 60;
const start = (decision: Decision | undefined) => decision as StartDecision;
const time = (at: Date | null | undefined) =>
  at == null
    ? null
    : new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Europe/Paris',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(at);

/** Every option a start decision weighed, the chosen one first. */
const options = (decision: Decision | undefined): Option[] => {
  const d = start(decision);
  return [d.chosen, ...d.passedOver.map((entry) => entry.option)];
};
const optionOf = (decision: Decision | undefined, plateId: string) =>
  options(decision).find((o) => o.plateId === plateId);

/** The worked example with Luna alone, ready at `now`. */
function luna(input: SchedulerInput = workedExample()): SchedulerInput {
  return { ...input, printers: input.printers.filter((printer) => printer.id === 'luna') };
}

describe('print times from history (17.7)', () => {
  it('an evening print planned from history ends before the last visit', () => {
    // From the slicer, the handles end 23:25 and idle until 08:00; from history they take 2 h 30 min.
    const slicer = luna();
    expect(time(optionOf(decide(slicer)[0], 'handles')?.clearAt)).toBe('08:00');
    const history = {
      ...slicer,
      plates: slicer.plates.map((p) => (p.id === HANDLES.id ? { ...p, historyS: 150 * MIN } : p)),
    };
    const handles = optionOf(decide(history)[0], 'handles');
    expect(time(handles?.endsAt)).toBe('22:40');
    expect(time(handles?.clearAt)).toBe('22:40');
  });

  it('a runout comes at the share of the history-based time', () => {
    const input = luna();
    const half = {
      ...input,
      plates: input.plates.map((p) => (p.id === HANDLES.id ? { ...p, historyS: 150 * MIN } : p)),
      printers: input.printers.map((p) => ({
        ...p,
        spool: p.spool === null ? null : { ...p.spool, remainingG: 50 },
      })),
    };
    // Luna heats 20:00 to 20:10; half of 2 h 30 min later the spool is empty.
    expect(time(optionOf(decide(half)[0], 'handles')?.runoutAt)).toBe('21:25');
  });
});

/** "Feather clips x10": 50 minutes, picked off and counted by hand, for the scratching posts. */
const CLIPS: SchedulerPlate = {
  ...HANDLES,
  id: 'clips',
  versionId: 'clips-v1',
  name: 'Feather clips x10',
  durationS: 50 * MIN,
  yields: { 'feather-clip': 10 },
  ...oneSlot({ 'feather-clip': 10 }, 100),
  hassle: 'hassle',
};

const shift = (from: Date, to: Date, free?: boolean): Presence => ({
  locationId: 'farm',
  userId: 'whiskers',
  from,
  to,
  ...(free === undefined ? {} : { free }),
});

/**
 * Luna on the example's second morning: wand handles (priority 1.1, calm) and feather clips for the
 * scratching posts (2.2, hassle) are both short. The shift is free until 12:00 and busy after.
 */
function morning(at: string, presence?: Presence[]): SchedulerInput {
  const input = luna(workedExample(exampleTime(at, 1)));
  return {
    ...input,
    plates: [...input.plates.map((p) => ({ ...p, hassle: 'calm' as const })), CLIPS],
    orders: input.orders.map((o) =>
      o.id === 'posts' ? { ...o, demand: anyColour({ 'feather-clip': 40 }) } : o,
    ),
    presence: presence ?? [
      shift(exampleTime('08:00', 1), exampleTime('12:00', 1), true),
      shift(exampleTime('12:00', 1), exampleTime('20:00', 1), false),
    ],
  };
}

describe('hassle and free time (17.3 to 17.5)', () => {
  it("the spec's morning: someone free until 12:00 gets feather clips before wand handles", () => {
    const luna = start(decide(morning('09:00'))[0]);
    expect(luna.chosen.plateId).toBe('clips');
    expect(luna.chosen.freeTime).toBe(true);
    expect(luna.rule).toBe('free_time');
  });

  it('after 12:00 the shift is busy and handles come first', () => {
    const luna = start(decide(morning('12:30'))[0]);
    expect(luna.chosen.plateId).toBe('handles');
    expect(luna.passedOver.find((p) => p.option.plateId === 'clips')?.reason).toBe('hassle_busy');
  });

  it('while everyone is busy a hassle plate prints only when nothing else fits', () => {
    const input = morning('12:30');
    const onlyClips = {
      ...input,
      orders: input.orders.map((o) => (o.id === 'posts' ? o : { ...o, demand: [] })),
    };
    expect(start(decide(onlyClips)[0]).chosen.plateId).toBe('clips');
  });

  it('an order at risk goes before a hassle plate in free time', () => {
    const luna = start(decide(morning('09:00'), { atRisk: new Set(['wands']) })[0]);
    expect(luna.chosen.plateId).toBe('handles');
    expect(luna.rule).toBe('deadline');
  });

  it('presence without a mark is busy', () => {
    const input = morning('09:00', [shift(exampleTime('08:00', 1), exampleTime('20:00', 1))]);
    expect(start(decide(input)[0]).chosen.plateId).toBe('handles');
  });

  it('the plate likely to follow is judged at its own heat time', () => {
    // Clips from 11:30 end after 12:00, when the shift is busy: handles follow them.
    const luna = start(decide(morning('11:30'))[0]);
    expect(luna.chosen.plateId).toBe('clips');
    expect(luna.chosen.followUp?.plateId).toBe('handles');
  });

  it('explain says someone free is on site', () => {
    const input = morning('09:00');
    const lines = explain(decide(input)[0] as Decision, input, time as (at: Date) => string);
    expect(lines).toContain('someone on site has time: a hassle plate goes first');
  });
});

describe('use up the spool or leave a stub (17.6)', () => {
  /** Luna with 12 g left: every plate needs 100 g, so the handles run out at 20:33. */
  function nearlyEmpty(input: SchedulerInput = luna(), limitS = 120 * MIN): SchedulerInput {
    return {
      ...input,
      printers: input.printers.map((p) => ({
        ...p,
        spool: p.spool === null ? null : { ...p.spool, remainingG: 12 },
        settings: { ...p.settings, runoutIdleMaxS: limitS },
      })),
    };
  }
  const nobodyTonight = (input: SchedulerInput): SchedulerInput => ({
    ...input,
    presence: input.presence.filter((p) => time(p.from) !== '22:00'),
  });

  it("the spec's Socks: a runout with nobody until 08:00 changes the spool first", () => {
    const luna = start(decide(nobodyTonight(nearlyEmpty()))[0]);
    const handles = options(luna).find((o) => o.plateId === 'handles');
    expect(handles?.spoolFirst).toBe(true);
    expect(handles?.runoutAt).toBeNull();
    expect(time(handles?.endsAt)).toBe('23:25');
    expect(luna.chosen.confirmationReasons).toContain('spool_first');
    expect(luna.awaitsConfirmation).toBe(true);
  });

  it('a pause within the limit uses the spool up', () => {
    // The 22:00 visit swaps the spool 1 h 27 min after the runout, within 2 hours.
    const handles = optionOf(decide(nearlyEmpty())[0], 'handles');
    expect(handles?.spoolFirst).toBe(false);
    expect(time(handles?.runoutAt)).toBe('20:33');
  });

  it("the order's limit wins over the printer's", () => {
    const input = nearlyEmpty();
    const strict = {
      ...input,
      orders: input.orders.map((o) => (o.id === 'wands' ? { ...o, runoutIdleMaxS: 60 * MIN } : o)),
    };
    expect(optionOf(decide(strict)[0], 'handles')?.spoolFirst).toBe(true);
  });

  it('without a limit the spool is used up, as before', () => {
    const input = nobodyTonight(nearlyEmpty());
    const unlimited = {
      ...input,
      printers: input.printers.map((p) => ({
        ...p,
        settings: { ...p.settings, runoutIdleMaxS: Number.POSITIVE_INFINITY },
      })),
    };
    expect(optionOf(decide(unlimited)[0], 'handles')?.spoolFirst).toBe(false);
  });

  it('spool_timing_first still drops a plate that runs out unattended within the limit', () => {
    const input = nearlyEmpty();
    const timing: SchedulerInput = {
      ...input,
      runoutPolicy: 'spool_timing_first',
      plates: input.plates.map((p) => (p.id === 'mice' ? { ...p, filamentG: 10 } : p)),
    };
    const luna = start(decide(timing)[0]);
    expect(luna.chosen.plateId).toBe('mice');
    const handles = luna.passedOver.find((p) => p.option.plateId === 'handles');
    expect(handles?.reason).toBe('runout_unattended');
  });

  it('explain says the spool is changed first', () => {
    const input = nobodyTonight(nearlyEmpty());
    const lines = explain(decide(input)[0] as Decision, input, time as (at: Date) => string);
    expect(lines).toContain('change the spool before the start and keep the rest as a stub');
  });
});

describe('lookahead over equal spans (17.9)', () => {
  /**
   * Luna at 16:10, with someone there until 19:30 and from 08:00. One order needs wand handles
   * (2 h 40 min), feather clips (1 h) and scratching post bases, a 12-hour plate for the night. Its
   * queue prints part by part, so balanced kits do not rank its plates.
   */
  function afternoon(): SchedulerInput {
    const input = luna(workedExample(exampleTime('16:10')));
    const handle = { ...HANDLES, durationS: 160 * MIN };
    const clips = { ...CLIPS, durationS: 60 * MIN, hassle: 'calm' as const };
    const night = { ...POST, durationS: 720 * MIN };
    return {
      ...input,
      plates: [handle, clips, night],
      queues: input.queues.map((q) => ({ ...q, partsOrder: 'part_by_part' as const })),
      orders: [
        {
          ...(input.orders[0] as SchedulerInput['orders'][number]),
          demand: anyColour({ handle: 8, 'feather-clip': 40, 'post-base': 4 }),
        },
      ],
      presence: [
        shift(exampleTime('08:00'), exampleTime('19:30')),
        shift(exampleTime('08:00', 1), exampleTime('19:30', 1)),
      ],
    };
  }

  it("the spec's 16:10: the clips' night is counted, and the handle with the night plate wins", () => {
    const decision = start(decide(afternoon())[0]);
    const clips = optionOf(decision, 'clips');
    const handles = optionOf(decision, 'handles');
    expect(clips?.followUp?.plateId).toBe('clips');
    expect(handles?.followUp?.plateId).toBe('post');
    expect(clips?.spanEndsAt).toEqual(handles?.spanEndsAt);
    expect(clips?.costS).toBeGreaterThan(handles?.costS ?? 0);
    expect(decision.chosen.plateId).toBe('handles');
  });

  it('the chain that sets the span counts its two plates in full', () => {
    // The night plate now, then a plate the next morning: the latest chain.
    const night = optionOf(decide(afternoon())[0], 'post');
    expect(night?.spanEndsAt).toEqual(night?.followUp?.clearAt);
    expect(night?.costS).toBe((night?.idleS ?? 0) + (night?.followUp?.idleS ?? 0));
  });

  it('without lookahead there is no span', () => {
    const decision = start(decide(afternoon(), { lookahead: false })[0]);
    expect(decision.chosen.spanEndsAt).toBeNull();
    expect(decision.chosen.costS).toBe(decision.chosen.idleS);
  });
});

describe('balanced kits (17.10)', () => {
  /** Luna at 09:00 on a busy day: the cat wands need handles (one a kit) and clips (two a kit). */
  function kits(handles: number, clips: number, change: Partial<SchedulerInput> = {}) {
    const input = luna(workedExample(exampleTime('09:00', 1)));
    return {
      ...input,
      plates: [HANDLES, { ...CLIPS, hassle: 'calm' as const }],
      orders: [
        {
          ...(input.orders[0] as SchedulerInput['orders'][number]),
          demand: [
            { partId: 'handle', count: handles, roles: [], perKit: 1 },
            { partId: 'feather-clip', count: clips, roles: [], perKit: 2 },
          ],
        },
      ],
      presence: [shift(exampleTime('08:00', 1), exampleTime('20:00', 1))],
      ...change,
    };
  }

  it('balanced kits prefer the part the kit lacks', () => {
    expect(start(decide(kits(20, 20))[0]).chosen.plateId).toBe('handles');
    expect(start(decide(kits(10, 60))[0]).chosen.plateId).toBe('clips');
    expect(optionOf(decide(kits(10, 60))[0], 'clips')?.kitsShort).toBe(30);
  });

  it('part by part leaves it to cost', () => {
    const input = kits(20, 20);
    const byPart = {
      ...input,
      queues: input.queues.map((q) => ({ ...q, partsOrder: 'part_by_part' as const })),
    };
    expect(options(decide(byPart)[0]).every((o) => o.kitsShort === 0)).toBe(true);
  });

  it('a standing need balances toward its stock target too', () => {
    // 10 handles and 60 clips short of the target: the clips are 30 kits behind.
    const input = kits(10, 60);
    const standing = { ...input, orders: input.orders.map((o) => ({ ...o, standing: true })) };
    const decision = decide(standing)[0];
    expect(optionOf(decision, 'clips')?.kitsShort).toBe(30);
    expect(optionOf(decision, 'handles')?.kitsShort).toBe(10);
    expect(start(decision).chosen.plateId).toBe('clips');
  });
});
