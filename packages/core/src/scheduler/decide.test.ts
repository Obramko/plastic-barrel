import { describe, expect, it } from 'vitest';
import type { PrintBlock, PrintBlockPolicy } from '../blocks/model.ts';
import { busyEnd, decide } from './decide.ts';
import { anyColour } from './fixtures/filament.ts';
import {
  CAT_WANDS,
  HANDLE_AND_BASE,
  kitPlates,
  SCRATCHING_POSTS,
  WAND_HANDLES,
} from './fixtures/kit-plates.ts';
import { exampleTime, MICE, MICE_SHORT, workedExample } from './fixtures/worked-example.ts';
import type {
  Allocation,
  Decision,
  SchedulerInput,
  SchedulerPrinter,
  SchedulerPrinterState,
  StartDecision,
  WaitDecision,
} from './model.ts';

const MIN = 60;
const byPrinter = (decisions: Decision[]) =>
  new Map(decisions.map((decision) => [decision.printerId, decision]));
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

/** The worked example with only the named printers, the others left out of the farm. */
function only(input: SchedulerInput, ids: string[]): SchedulerInput {
  return { ...input, printers: input.printers.filter((printer) => ids.includes(printer.id)) };
}

function withPrinter(
  input: SchedulerInput,
  id: string,
  change: Partial<SchedulerPrinter>,
): SchedulerInput {
  return {
    ...input,
    printers: input.printers.map((printer) =>
      printer.id === id ? { ...printer, ...change } : printer,
    ),
  };
}

const policy = (overrunMin: number, preheatBeforeEndMin: number, autoStartAfter: boolean) =>
  ({
    overrunMin,
    preheatBeforeEndMin,
    autoStartAfter,
    measurementsAllowed: false,
  }) satisfies PrintBlockPolicy;

function block(
  from: Date,
  until: Date | null,
  rules: PrintBlockPolicy,
  note = 'neighbours sleep',
): PrintBlock {
  return {
    id: note,
    scope: { kind: 'farm' },
    note,
    timing: { kind: 'once', from, until },
    policy: rules,
    announce: { recipients: 'nobody', groupChats: false },
    setById: null,
    setBy: 'whiskers',
    createdAt: exampleTime('08:00'),
    liftedAt: null,
    liftedBy: null,
  };
}

describe('decide on the worked example', () => {
  it('the worked example at 20:00 gives the table of spec 10.6', () => {
    const decisions = byPrinter(decide(workedExample()));
    const row = (id: string) => {
      const decision = start(decisions.get(id));
      return [
        decision.chosen.plateId,
        time(decision.chosen.heatAt),
        time(decision.chosen.endsAt),
        time(decision.chosen.clearAt),
        decision.chosen.followUp?.plateId ?? null,
      ];
    };
    for (const id of ['ginger', 'nala', 'pumpkin', 'smokey']) {
      expect(row(id), id).toEqual(['mice', '20:00', '21:40', '22:00', 'handles']);
    }
    for (const id of ['luna', 'mittens']) {
      expect(row(id), id).toEqual(['mice', '20:10', '21:50', '22:00', 'post']);
    }
    for (const id of ['socks', 'tiger']) {
      expect(row(id), id).toEqual(['post', '20:10', '06:20', '08:00', 'handles']);
    }
    // Small printers choose first and take the four power units at 20:00.
    expect(start(decisions.get('luna')).powerWaitS).toBe(10 * MIN);
  });

  it("Ginger's free swap (10.4)", () => {
    const ginger = start(byPrinter(decide(workedExample())).get('ginger'));
    expect(ginger.rule).toBe('free_swap');
    expect(ginger.chosen.idleS).toBe(20 * MIN);
    expect(ginger.chosen.followUp).toMatchObject({
      plateId: 'handles',
      idleS: (6 * 60 + 35) * MIN,
    });
    expect(time(ginger.chosen.followUp?.endsAt)).toBe('01:25');
    const handles = ginger.passedOver.find((entry) => entry.option.plateId === 'handles');
    expect(handles?.option.idleS).toBe((8 * 60 + 35) * MIN);
    expect(handles?.reason).toBe('swapped_out');
  });

  it("Luna's idle swap saves 8 h 15 min (10.5)", () => {
    const luna = start(byPrinter(decide(workedExample())).get('luna'));
    expect(luna.rule).toBe('idle_swap');
    expect(luna.chosen.costS).toBe(10 * MIN);
    const handles = luna.passedOver.find((entry) => entry.option.plateId === 'handles');
    expect(handles).toMatchObject({ reason: 'swapped_out', savedS: (8 * 60 + 15) * MIN });
    expect(time(luna.chosen.followUp?.heatAt)).toBe('22:10');
    expect(time(luna.chosen.followUp?.endsAt)).toBe('08:20');
  });

  it('priority_only leaves the handles everywhere', () => {
    const input = workedExample();
    const decisions = decide({
      ...input,
      printers: input.printers.map((printer) => ({
        ...printer,
        settings: { ...printer.settings, swapStrategy: 'priority_only' as const },
      })),
    });
    expect(decisions.map((decision) => start(decision).chosen.plateId)).toEqual(
      Array(8).fill('handles'),
    );
  });

  it('the same input twice gives equal decisions', () => {
    expect(decide(workedExample())).toEqual(decide(workedExample()));
  });

  it('the ranking callback reorders within a priority', () => {
    const decisions = decide(only(workedExample(), ['ginger']), {
      rank: (_printerId, options) => [...options].reverse(),
    });
    // Reversed, the mouse shells rank first and stay: nothing below saves the threshold.
    expect(start(decisions[0]).chosen.plateId).toBe('mice');
    expect(start(decisions[0]).rule).toBe('priority');
  });

  it('the plates the input allows a printer are its only candidates, in the lookahead too', () => {
    const input = only(workedExample(), ['ginger']);
    const decisions = decide({ ...input, allowed: { ginger: ['mice'] } });
    const ginger = start(decisions[0]);
    expect(ginger.chosen.plateId).toBe('mice');
    expect(ginger.chosen.followUp?.plateId).toBe('mice');
    expect(ginger.rule).toBe('only_option');
  });

  it('a printer the allowed plates do not name may consider every plate', () => {
    const input = only(workedExample(), ['ginger']);
    expect(decide({ ...input, allowed: { tiger: [] } })).toEqual(decide(input));
  });

  it('the ranking callback reads the input it ranks for', () => {
    const input = only(workedExample(), ['ginger']);
    const seen: unknown[] = [];
    decide(input, {
      rank: (printerId, options, ranked) => {
        seen.push([printerId, ranked]);
        return options;
      },
    });
    expect(seen).toEqual([['ginger', input]]);
  });

  it('the allowed mask removes a candidate from the lookahead too', () => {
    const decisions = decide(only(workedExample(), ['ginger']), {
      allowed: (_printerId, plateId) => plateId !== 'handles',
    });
    const ginger = start(decisions[0]);
    expect(ginger.chosen.plateId).toBe('mice');
    expect(ginger.chosen.followUp?.plateId).toBe('mice');
    expect(ginger.rule).toBe('only_option');
  });

  it.each([
    ['offline', { kind: 'unavailable', reason: 'offline' }],
    ['manual', { kind: 'unavailable', reason: 'manual' }],
    ['out_of_service', { kind: 'unavailable', reason: 'out_of_service' }],
    ['needs_check', { kind: 'unavailable', reason: 'needs_check' }],
    ['not_cleared', { kind: 'unavailable', reason: 'not_cleared' }],
    ['cooling', { kind: 'unavailable', reason: 'cooling' }],
    ['heating_by_hand', { kind: 'unavailable', reason: 'heating_by_hand' }],
    ['error', { kind: 'unavailable', reason: 'error' }],
    ['measuring', { kind: 'measuring', endsAt: exampleTime('20:35') }],
    [
      'busy',
      { kind: 'busy', endsAt: exampleTime('21:00'), plateId: null, parts: [], paused: false },
    ],
  ] satisfies Array<[string, SchedulerPrinterState]>)(
    'an unavailable printer gets no decision: %s',
    (_name, state) => {
      const input = withPrinter(only(workedExample(), ['tiger']), 'tiger', { state });
      expect(decide(input)).toEqual([]);
    },
  );

  it('a printer without a spool waits for filament', () => {
    const input = withPrinter(only(workedExample(), ['tiger']), 'tiger', { spool: null });
    expect(decide(input)).toEqual([{ printerId: 'tiger', kind: 'wait', reason: 'no_filament' }]);
  });
});

describe('decide on planned visits', () => {
  it('a plate that ends with the group costs less than one that opens it', () => {
    const base = only(workedExample(), ['ginger', 'nala']);
    const input: SchedulerInput = {
      ...withPrinter(base, 'nala', {
        state: {
          kind: 'busy',
          endsAt: exampleTime('21:40'),
          plateId: null,
          parts: [],
          paused: false,
        },
      }),
      plates: [MICE_SHORT, MICE],
      presence: [
        {
          locationId: 'farm',
          userId: 'whiskers',
          from: exampleTime('20:00'),
          to: exampleTime('23:00'),
        },
      ],
      farmValues: { ...base.farmValues, toleranceS: 45 * MIN },
    };
    const ginger = start(byPrinter(decide(input, { lookahead: false })).get('ginger'));
    expect(ginger.chosen.plateId).toBe('mice');
    expect(time(ginger.chosen.endsAt)).toBe('21:40');
    expect(ginger.chosen.idleS).toBe(0);
    const [other] = ginger.passedOver;
    expect(time(other?.option.endsAt)).toBe('21:10');
    expect(other?.option.idleS).toBe(30 * MIN);
  });

  it('a plate that waits to be cleared takes its place in the walk before a new one', () => {
    const base = only(workedExample(), ['ginger', 'nala']);
    const input: SchedulerInput = {
      ...withPrinter(base, 'nala', {
        state: { kind: 'unavailable', reason: 'not_cleared', readyAt: exampleTime('19:50') },
      }),
      plates: [MICE],
      presence: [
        {
          locationId: 'farm',
          userId: 'whiskers',
          from: exampleTime('20:00'),
          to: exampleTime('23:00'),
        },
      ],
      farmValues: { ...base.farmValues, toleranceS: 120 * MIN, clearMaxS: 90 },
    };
    const ginger = start(byPrinter(decide(input, { lookahead: false })).get('ginger'));
    expect(time(ginger.chosen.endsAt)).toBe('21:40');
    expect(ginger.chosen.clearAt).toEqual(new Date(exampleTime('21:43').getTime()));
  });

  describe('the presence changes of 10.7', () => {
    const someone = (userId: string, from: Date, to: Date) => ({
      locationId: 'farm',
      userId,
      from,
      to,
    });
    const tigerUntil = (leaves: Date) => {
      const input: SchedulerInput = {
        ...only(workedExample(exampleTime('20:10')), ['tiger']),
        lastVisitAt: { farm: exampleTime('20:00') },
        presence: [
          someone('day', exampleTime('13:00'), leaves),
          someone('morning', exampleTime('08:00', 1), exampleTime('14:00', 1)),
          someone('day', exampleTime('13:00', 1), exampleTime('21:00', 1)),
        ],
      };
      return start(byPrinter(decide(input)).get('tiger')).chosen;
    };

    it('"I\'ll stay until 23:45": the wand handles, cleared as they end', () => {
      const chosen = tigerUntil(exampleTime('23:45'));
      expect(chosen.plateId).toBe('handles');
      expect(time(chosen.endsAt)).toBe('23:35');
      expect(time(chosen.clearAt)).toBe('23:35');
      expect(chosen.idleS).toBe(0);
    });

    it('"I\'m leaving at 21:00": the post base, since the shells would wait until 08:00', () => {
      const chosen = tigerUntil(exampleTime('21:00'));
      expect(chosen.plateId).toBe('post');
      expect(time(chosen.clearAt)).toBe('08:00');
    });
  });
});

describe('decide under print blocks', () => {
  /** Spec 10.8 reads its numbers with nobody at 22:00 and someone from 07:00, when the block ends. */
  const nightInput = (now: Date) => {
    const input = only(workedExample(now), ['tiger']);
    return {
      ...input,
      presence: [
        {
          locationId: 'farm',
          userId: 'whiskers',
          from: exampleTime('20:00'),
          to: exampleTime('20:20'),
        },
        {
          locationId: 'farm',
          userId: 'whiskers',
          from: exampleTime('07:00', 1),
          to: exampleTime('20:00', 1),
        },
      ],
    };
  };

  it("blocked time is not idle: Tiger's 9 h 20 min costs 20 min (10.8)", () => {
    const input = nightInput(exampleTime('20:00'));
    const decisions = decide({
      ...input,
      blocks: [block(exampleTime('22:00'), exampleTime('07:00', 1), policy(0, 0, true))],
    });
    const tiger = start(decisions[0]);
    expect(tiger.chosen.plateId).toBe('mice');
    expect(time(tiger.chosen.endsAt)).toBe('21:40');
    expect(time(tiger.chosen.clearAt)).toBe('07:00');
    expect(tiger.chosen.idleS).toBe(20 * MIN);
    expect(tiger.skipped.map((plate) => [plate.plateId, time(plate.endsAt)])).toEqual([
      ['handles', '23:25'],
      ['post', '06:10'],
    ]);
  });

  it('at 21:00 nothing ends before 22:00, so a plate is reserved for 07:00 (10.8)', () => {
    const input = nightInput(exampleTime('21:00'));
    const tiger = start(
      decide({
        ...input,
        blocks: [block(exampleTime('22:00'), exampleTime('07:00', 1), policy(0, 0, true))],
      })[0],
    );
    // Alone on the farm Tiger takes the handles; the spec's post base comes from the demand the
    // other seven printers have already taken.
    expect(tiger.chosen.plateId).toBe('handles');
    expect(time(tiger.chosen.heatAt)).toBe('07:00');
    expect(tiger.awaitsConfirmation).toBe(false);
  });

  it('a window without an end reserves nothing (5.5)', () => {
    const input = only(workedExample(), ['tiger']);
    const [decision] = decide({
      ...input,
      blocks: [block(exampleTime('19:00'), null, policy(0, 0, false), 'power outage')],
    });
    expect(decision).toMatchObject({ kind: 'wait', reason: 'print_block' });
    expect((decision as WaitDecision).stretch?.to).toBeNull();
  });

  it('the wait for a confirmation counts as idle from the window end (5.4)', () => {
    const input = only(workedExample(exampleTime('21:00')), ['tiger']);
    const tiger = start(
      decide({
        ...input,
        blocks: [
          block(
            exampleTime('21:30'),
            exampleTime('08:00', 1),
            policy(0, 0, false),
            'planned power cut',
          ),
        ],
      })[0],
    );
    expect(tiger.awaitsConfirmation).toBe(true);
    expect(time(tiger.chosen.heatAt)).toBe('08:00');
    // Planned from the window's end, with no idle counted inside it.
    expect(time(tiger.chosen.printAt)).toBe('08:10');
  });
});

describe('decide with cooling, pauses, locations and presence', () => {
  const someone = (from: Date, to: Date, locationId = 'farm') => ({
    locationId,
    userId: 'whiskers',
    from,
    to,
  });

  it('cooling moves the clearing visit', () => {
    // Luna alone: mouse shells from 20:10 end 21:50; someone drops in 22:00 to 22:05, then 08:00.
    const input = {
      ...only(workedExample(exampleTime('20:10')), ['luna']),
      presence: [
        someone(exampleTime('22:00'), exampleTime('22:05')),
        someone(exampleTime('08:00', 1), exampleTime('20:00', 1)),
      ],
    };
    const shells = (decisions: Decision[]) =>
      start(decisions[0])
        .passedOver.concat([
          { option: start(decisions[0]).chosen, reason: 'same_priority', savedS: 0 },
        ])
        .find((entry) => entry.option.plateId === 'mice')?.option;
    expect(time(shells(decide(input))?.clearAt)).toBe('22:00');
    const cooled = shells(decide(withPrinter(input, 'luna', { coolingS: 20 * MIN })));
    expect(time(cooled?.endsAt)).toBe('21:50');
    expect(time(cooled?.clearAt)).toBe('08:00');
  });

  it('startMeshS is added to every plate duration', () => {
    const input = withPrinter(only(workedExample(), ['luna']), 'luna', { startMeshS: 3 * MIN });
    const luna = start(decide(input)[0]);
    const all = [luna.chosen, ...luna.passedOver.map((entry) => entry.option)];
    expect(time(all.find((o) => o.plateId === 'mice')?.endsAt)).toBe('21:43');
    expect(time(all.find((o) => o.plateId === 'handles')?.endsAt)).toBe('23:28');
  });

  it('a paused printer ends after its spool change in the walk', () => {
    // At 20:30 Tiger is paused for a spool with an hour left; the 22:00 visit swaps it in 5 minutes.
    const input = withPrinter(only(workedExample(exampleTime('20:30')), ['tiger']), 'tiger', {
      state: {
        kind: 'busy',
        endsAt: exampleTime('21:30'),
        plateId: 'handles',
        parts: ['handle'],
        paused: true,
        needsSpool: true,
      },
    });
    expect(time(busyEnd(input.printers[0] as SchedulerPrinter, input))).toBe('23:05');
  });

  it('a printer paused for a reason the farm does not know ends after the look in the walk', () => {
    // The 22:00 visit looks at Tiger, which takes a clear's time, and it runs its last hour.
    const input = withPrinter(only(workedExample(exampleTime('20:30')), ['tiger']), 'tiger', {
      state: {
        kind: 'busy',
        endsAt: exampleTime('21:30'),
        plateId: 'handles',
        parts: ['handle'],
        paused: true,
      },
    });
    const values = { ...input, farmValues: { ...input.farmValues, clearMaxS: 120 } };
    expect(time(busyEnd(values.printers[0] as SchedulerPrinter, values))).toBe('23:02');
  });

  it('two locations keep their own visits', () => {
    const input = workedExample();
    const lid = {
      ...input.plates[1],
      id: 'lid',
      name: 'Litter box lid',
      durationS: 170 * MIN,
      yields: { lid: 1 },
    };
    const printers = input.printers
      .filter((printer) => ['tiger', 'smokey'].includes(printer.id))
      .map((printer) => ({
        ...printer,
        power: null,
        locationId: printer.id === 'smokey' ? 'home' : 'farm',
      }));
    const decisions = byPrinter(
      decide({
        ...input,
        printers,
        plates: [lid as SchedulerInput['plates'][number]],
        orders: [
          {
            id: 'lids',
            name: 'Lids',
            queueId: 'toys',
            priority: 1,
            deadline: null,
            standing: false,
            runoutIdleMaxS: null,
            demand: anyColour({ lid: 10 }),
          },
        ],
        presence: [
          someone(exampleTime('20:00'), exampleTime('23:00')),
          someone(exampleTime('08:00', 1), exampleTime('20:00', 1), 'home'),
        ],
        lastVisitAt: { farm: null, home: null },
        zones: { farm: 'Europe/Paris', home: 'Europe/Paris' },
      }),
    );
    const tiger = start(decisions.get('tiger'));
    const smokey = start(decisions.get('smokey'));
    expect(time(tiger.chosen.endsAt)).toBe('23:00');
    expect(tiger.chosen.idleS).toBe(0);
    expect(time(smokey.chosen.endsAt)).toBe('23:00');
    expect(time(smokey.chosen.clearAt)).toBe('08:00');
    expect(smokey.chosen.idleS).toBe(9 * 3600);
  });
});

describe('reservations and replanning', () => {
  /**
   * Tiger alone with two plates of the same order: "Wand handles x4" (60 minutes, cleared 8 minutes
   * after it ends) and "Wand handles x4, slow" (68 minutes, cleared as it ends at the 21:18 drop-in).
   */
  function farm(
    reserved: Partial<Extract<SchedulerPrinter['state'], { kind: 'reserved' }>> | null = {},
  ) {
    const input = only(workedExample(), ['tiger']);
    const fast = { ...input.plates[0], id: 'fast', name: 'Wand handles x4', durationS: 60 * MIN };
    const slow = {
      ...input.plates[0],
      id: 'slow',
      name: 'Wand handles x4, slow',
      durationS: 68 * MIN,
    };
    const state =
      reserved === null
        ? ({ kind: 'ready' } as const)
        : ({
            kind: 'reserved',
            plateId: 'fast',
            orderId: 'wands',
            allocation: [{ orderId: 'wands', parts: { handle: 4 } }] as Allocation,
            heatAt: exampleTime('20:01'),
            printAt: exampleTime('20:11'),
            endsAt: exampleTime('21:11'),
            awaitsConfirmation: false,
            confirmedAt: null,
            preheatSentAt: null,
            ...reserved,
          } as const);
    return withPrinter(
      {
        ...input,
        plates: [fast, slow] as SchedulerInput['plates'],
        orders: [input.orders[0] as SchedulerInput['orders'][number]],
        presence: [
          {
            locationId: 'farm',
            userId: 'whiskers',
            from: exampleTime('20:00'),
            to: exampleTime('20:20'),
          },
          {
            locationId: 'farm',
            userId: 'whiskers',
            from: exampleTime('21:18'),
            to: exampleTime('21:30'),
          },
        ],
      },
      'tiger',
      { state },
    );
  }
  const decideTiger = (input: SchedulerInput, options = {}) =>
    start(decide(input, { lookahead: false, ...options })[0]);

  it('a reservation gives its parts back before the step', () => {
    const input = farm();
    // One plate's worth of handles is left, and the reservation's own plate may take it.
    const tiger = decideTiger({
      ...input,
      orders: input.orders.map((order) => ({ ...order, demand: anyColour({ handle: 4 }) })),
    });
    expect(tiger.chosen.plateId).toBe('fast');
  });

  it('a reservation stays below the minimum saving', () => {
    const tiger = decideTiger(farm());
    expect(tiger.rule).toBe('kept_reservation');
    expect(tiger.chosen.plateId).toBe('fast');
    expect(tiger.replaces).toBeNull();
    expect(tiger.passedOver).toContainEqual(
      expect.objectContaining({ reason: 'kept_reservation', savedS: 8 * MIN }),
    );
  });

  it('it switches with the setting at 0', () => {
    const input = farm();
    const tiger = decideTiger(
      withPrinter(input, 'tiger', {
        settings: { ...(input.printers[0] as SchedulerPrinter).settings, reservationMinSavingS: 0 },
      }),
    );
    expect(tiger.chosen.plateId).toBe('slow');
    expect(tiger.replaces).toEqual({ plateId: 'fast', orderId: 'wands' });
  });

  it('a presence change switches it whatever the saving', () => {
    const change = {
      kind: 'coming' as const,
      userId: 'whiskers',
      locationId: 'farm',
      from: exampleTime('21:18'),
      to: exampleTime('21:30'),
    };
    const tiger = decideTiger(farm(), { presenceChange: change });
    expect(tiger.chosen.plateId).toBe('slow');
    expect(tiger.presenceChange).toEqual(change);
  });

  it('a presence change at another location leaves the minimum saving in force', () => {
    const change = {
      kind: 'coming' as const,
      userId: 'whiskers',
      locationId: 'home',
      from: exampleTime('21:18'),
      to: exampleTime('21:30'),
    };
    const tiger = decideTiger(farm(), { presenceChange: change });
    expect(tiger.chosen.plateId).toBe('fast');
  });

  it('a deadline at risk switches it', () => {
    const input = farm();
    const urgent = {
      ...(input.orders[0] as SchedulerInput['orders'][number]),
      id: 'urgent',
      priority: 2,
    };
    const slow = input.plates.find((plate) => plate.id === 'slow');
    const tiger = decideTiger(
      {
        ...input,
        orders: [...input.orders, urgent],
        plates: input.plates.map((plate) =>
          plate.id === 'slow'
            ? { ...(slow as SchedulerInput['plates'][number]), yields: { wand: 4 } }
            : plate,
        ),
      },
      { atRisk: new Set(['urgent']) },
    );
    // The slow plate makes the urgent order's part only; the deadline wins over the reservation.
    expect(tiger.chosen.plateId).toBe('fast');
    // Now the urgent order needs the slow plate's part: the deadline replaces the reservation.
    const withUrgentPart = {
      ...input,
      orders: [...input.orders, { ...urgent, demand: anyColour({ wand: 4 }) }],
      plates: input.plates.map((plate) =>
        plate.id === 'slow'
          ? { ...(slow as SchedulerInput['plates'][number]), yields: { wand: 4 } }
          : plate,
      ),
    };
    const switched = decideTiger(withUrgentPart, { atRisk: new Set(['urgent']) });
    expect(switched.chosen.orderId).toBe('urgent');
    expect(switched.chosen.plateId).toBe('slow');
    expect(switched.rule).toBe('deadline');
    expect(switched.replaces).toEqual({ plateId: 'fast', orderId: 'wands' });
  });

  /** The farm with an urgent order that takes every handle, so it leads both plates. */
  const urgentLeads = (reserved: Parameters<typeof farm>[0] = {}) => {
    const input = farm(reserved);
    const urgent = {
      ...(input.orders[0] as SchedulerInput['orders'][number]),
      id: 'urgent',
      priority: 2,
      demand: anyColour({ handle: 8 }),
    };
    return { ...input, orders: [...input.orders, urgent] };
  };

  it('a reservation whose lead order changes is still the reserved plate', () => {
    const tiger = decideTiger(urgentLeads(), { atRisk: new Set(['urgent']) });
    // "slow" saves 8 minutes, less than the minimum: the plate stays, now for the urgent order.
    expect(tiger.rule).toBe('kept_reservation');
    expect(tiger.chosen.plateId).toBe('fast');
    expect(tiger.chosen.orderId).toBe('urgent');
    expect(tiger.replaces).toBeNull();
  });

  it('a confirmed reservation stays frozen when its lead order changes', () => {
    const tiger = decideTiger(urgentLeads({ confirmedAt: exampleTime('19:55') }), {
      atRisk: new Set(['urgent']),
    });
    expect(tiger.rule).toBe('frozen');
    expect(tiger.frozen).toBe(true);
    expect(tiger.chosen.plateId).toBe('fast');
    expect(tiger.replaces).toBeNull();
  });

  it('a locked reservation is busy and holds its power', () => {
    const input = workedExample();
    const locked = {
      ...input,
      printers: input.printers
        .filter((printer) => ['tiger', 'luna'].includes(printer.id))
        .map((printer) =>
          printer.id === 'tiger'
            ? {
                ...printer,
                state: {
                  kind: 'reserved' as const,
                  plateId: 'post',
                  orderId: 'posts',
                  allocation: [{ orderId: 'posts', parts: { 'post-base': 1 } }],
                  heatAt: exampleTime('20:00'),
                  printAt: exampleTime('20:10'),
                  endsAt: exampleTime('06:10', 1),
                  awaitsConfirmation: false,
                  confirmedAt: null,
                  preheatSentAt: exampleTime('20:00'),
                },
              }
            : printer,
        ),
      powerSources: [{ id: 'inverter', locationId: 'farm', name: 'Inverter', capacity: 1 }],
    };
    const decisions = decide(locked);
    expect(decisions.map((decision) => decision.printerId)).toEqual(['luna']);
    expect(time(start(decisions[0]).chosen.heatAt)).toBe('20:10');
  });

  it('a block that forbids heating now stops a pre-heat whose print was not sent', () => {
    const night = block(exampleTime('22:00'), exampleTime('07:00', 1), policy(0, 10, true));
    const heating = (now: string, heatAt: string) => {
      const input = only(workedExample(exampleTime(now, 1)), ['tiger']);
      return {
        ...withPrinter(input, 'tiger', {
          state: {
            kind: 'reserved',
            plateId: 'handles',
            orderId: 'wands',
            allocation: [{ orderId: 'wands', parts: { handle: 4 } }],
            heatAt: exampleTime(heatAt, 1),
            printAt: exampleTime('07:00', 1),
            endsAt: exampleTime('10:15', 1),
            awaitsConfirmation: false,
            confirmedAt: null,
            preheatSentAt: exampleTime(heatAt, 1),
          },
        }),
        blocks: [night],
      };
    };
    const stopped = decide(heating('06:45', '06:45'));
    expect(stopped[0]).toMatchObject({ printerId: 'tiger', cancelsPreheat: true });
    expect(decide(heating('06:50', '06:50'))).toEqual([]);
  });

  it('a reservation past its heat time whose pre-heat was never sent is decided again', () => {
    // The power slot was refused at 19:30 (C1): the printer waits and the next run replans.
    const waiting = decide(farm({ heatAt: exampleTime('19:30') }), { lookahead: false });
    expect(waiting.map((decision) => decision.printerId)).toEqual(['tiger']);
    const heating = decide(
      farm({ heatAt: exampleTime('19:30'), preheatSentAt: exampleTime('19:30') }),
      { lookahead: false },
    );
    expect(heating).toEqual([]);
  });

  it('a reservation awaiting confirmation is not locked and does not pre-heat', () => {
    const tiger = decide(farm({ heatAt: exampleTime('19:30'), awaitsConfirmation: true }), {
      lookahead: false,
    });
    expect(tiger).toHaveLength(1);
    expect(tiger[0]?.kind).toBe('start');
  });

  it('a confirmed reservation is frozen: a better plate gives rule frozen, the plate stays', () => {
    const tiger = decideTiger(farm({ confirmedAt: exampleTime('19:55') }), {
      presenceChange: {
        kind: 'coming',
        userId: 'whiskers',
        locationId: 'farm',
        from: exampleTime('21:18'),
        to: exampleTime('21:30'),
      },
    });
    expect(tiger.rule).toBe('frozen');
    expect(tiger.frozen).toBe(true);
    expect(tiger.chosen.plateId).toBe('fast');
    expect(tiger.replaces).toBeNull();
    expect(tiger.passedOver).toContainEqual(
      expect.objectContaining({
        reason: 'kept_reservation',
        option: expect.objectContaining({ plateId: 'slow' }),
      }),
    );
  });
});

describe('bed measurements in free time', () => {
  const need = (minutes: number, forced = false) => ({
    due: true,
    forced,
    expectedS: (minutes - 10) * MIN,
    heatUpS: 10 * MIN,
  });
  const mittens = (minutes: number, forced = false, now = exampleTime('20:00')) =>
    withPrinter(only(workedExample(now), ['mittens']), 'mittens', {
      measurement: need(minutes, forced),
    });
  const run = (input: SchedulerInput, options = {}) => start(decide(input, options)[0]);

  it('a 35-minute measurement before mouse shells keeps the 22:00 visit', () => {
    const decision = run(mittens(35));
    expect(decision.measurementFirst).toEqual({
      at: exampleTime('20:00'),
      endsAt: exampleTime('20:35'),
    });
    expect(decision.chosen.plateId).toBe('mice');
    expect(time(decision.chosen.heatAt)).toBe('20:35');
    expect(time(decision.chosen.endsAt)).toBe('22:15');
    expect(time(decision.chosen.clearAt)).toBe('22:15');
    expect(decision.measurementSkipped).toBeNull();
  });

  it('it is skipped would_add_idle when the plate would slip to 08:00', () => {
    const decision = run(mittens(90));
    expect(decision.measurementFirst).toBeNull();
    expect(decision.measurementSkipped).toBe('would_add_idle');
    expect(time(decision.chosen.endsAt)).toBe('21:40');
  });

  it('nothing to print measures now', () => {
    const input = mittens(35);
    const decisions = decide({
      ...input,
      orders: input.orders.map((order) => ({ ...order, demand: anyColour({}) })),
    });
    expect(decisions).toEqual([
      {
        printerId: 'mittens',
        kind: 'measure',
        at: exampleTime('20:00'),
        endsAt: exampleTime('20:35'),
        reason: 'nothing_to_print',
      },
    ]);
  });

  it('forced measures even when the plate slips', () => {
    const decision = run(mittens(90, true));
    expect(decision.measurementFirst).toEqual({
      at: exampleTime('20:00'),
      endsAt: exampleTime('21:30'),
    });
    expect(time(decision.chosen.clearAt)).toBe('08:00');
  });

  it('an order at risk skips deadline_at_risk unless forced', () => {
    expect(
      run(mittens(35), { atRisk: new Set(['mice', 'wands', 'posts']) }).measurementSkipped,
    ).toBe('deadline_at_risk');
    expect(
      run(mittens(35, true), { atRisk: new Set(['mice', 'wands', 'posts']) }).measurementFirst,
    ).not.toBeNull();
  });

  const quiet = (
    from: string,
    to: string,
    measurementsAllowed: boolean,
    note: string,
  ): PrintBlock => ({
    ...block(
      exampleTime(from),
      exampleTime(to),
      { ...policy(180, 0, true), measurementsAllowed },
      note,
    ),
  });

  it('a block that forbids measurements skips block', () => {
    const input = { ...mittens(35), blocks: [quiet('20:20', '20:40', false, 'nap time')] };
    const decision = run(input);
    expect(decision.measurementSkipped).toBe('block');
    expect(time(decision.chosen.heatAt)).toBe('20:00');
  });

  it('two overlapping blocks: strictest wins', () => {
    const input = {
      ...mittens(35),
      blocks: [
        quiet('20:10', '20:30', true, 'vacuuming'),
        quiet('20:20', '20:40', false, 'nap time'),
      ],
    };
    expect(run(input).measurementSkipped).toBe('block');
  });

  it('one heater of capacity and Luna pre-heating: waiting_for_power', () => {
    const input = {
      ...mittens(35),
      powerSources: [{ id: 'inverter', locationId: 'farm', name: 'Inverter', capacity: 1 }],
      powerHolds: [
        { sourceId: 'inverter', cost: 1, from: exampleTime('19:55'), to: exampleTime('20:05') },
      ],
    };
    const decision = run(input);
    expect(decision.measurementSkipped).toBe('waiting_for_power');
    expect(time(decision.chosen.heatAt)).toBe('20:05');
  });
});

describe('plates for several orders', () => {
  /** The kit farm with the cat wands needing only `handle` handles and no clips. */
  function handlesOnly(handle: number, ids = ['luna']): SchedulerInput {
    const input = kitPlates();
    return only(
      {
        ...input,
        orders: [{ ...CAT_WANDS, demand: anyColour({ handle }) }, SCRATCHING_POSTS],
      },
      ids,
    );
  }
  /** Both handle plates take as long as the combined one, so they cost the same. */
  const equalCost = (input: SchedulerInput): SchedulerInput => ({
    ...input,
    plates: input.plates.map((plate) =>
      plate.id === WAND_HANDLES.id ? { ...plate, durationS: HANDLE_AND_BASE.durationS } : plate,
    ),
  });
  const luna = (input: SchedulerInput, options = {}) =>
    start(byPrinter(decide(input, { lookahead: false, ...options })).get('luna'));
  const withThreshold = (input: SchedulerInput, swapThresholdS: number) =>
    withPrinter(input, 'luna', {
      settings: { ...(input.printers[0] as SchedulerPrinter).settings, swapThresholdS },
    });

  it('a combined plate ranks by the highest priority it serves', () => {
    const decision = luna(equalCost(handlesOnly(1)));
    const handles = decision.passedOver.find((e) => e.option.plateId === 'wand-handles');
    expect(decision.chosen.plateId).toBe('handle-and-base');
    expect([decision.chosen.queuePriority, decision.chosen.orderPriority]).toEqual([1, 1]);
    expect(handles?.reason).toBe('same_priority');
    expect(decision.chosen.surplus).toBe(0);
    expect(decision.chosen.allocation).toEqual([
      { orderId: 'cat-wands', parts: { handle: 1 } },
      { orderId: 'scratching-posts', parts: { base: 1 } },
    ]);
  });

  it('a plate only for orders at risk ranks above a combined plate', () => {
    const decision = luna(equalCost(handlesOnly(2)), { atRisk: new Set(['cat-wands']) });
    expect(decision.chosen.plateId).toBe('wand-handles');
    expect(decision.chosen.onlyAtRisk).toBe(true);
    expect(decision.rule).toBe('deadline');
    const combined = decision.passedOver.find((e) => e.option.plateId === 'handle-and-base');
    expect(combined?.reason).toBe('lower_priority');
  });

  it('a combined plate at risk replaces it only by saving N', () => {
    const atRisk = new Set(['cat-wands']);
    const swapped = luna(withThreshold(handlesOnly(2), 120 * MIN), { atRisk });
    expect(swapped.chosen.plateId).toBe('handle-and-base');
    expect(time(swapped.chosen.endsAt)).toBe('22:40');
    // Its end opens a visit of its own while someone is there, so it idles for nothing.
    expect(time(swapped.chosen.clearAt)).toBe('22:40');
    expect(swapped.rule).toBe('idle_swap');
    const handles = swapped.passedOver.find((e) => e.option.plateId === 'wand-handles');
    expect(handles?.reason).toBe('swapped_out');
    expect(time(handles?.option.endsAt)).toBe('23:15');
    expect(time(handles?.option.clearAt)).toBe('08:00');
    expect(handles?.savedS).toBe((8 * 60 + 45) * MIN);
    const kept = luna(withThreshold(handlesOnly(2), 600 * MIN), { atRisk });
    expect(kept.chosen.plateId).toBe('wand-handles');
  });

  it('nothing without an order at risk replaces a plate with one', () => {
    const input = handlesOnly(2);
    const kit = {
      ...CAT_WANDS,
      id: 'cat-wand-kit',
      name: 'Cat wand kit',
      priority: 2,
      demand: anyColour({ clipA: 4 }),
    };
    // Clips for an on-time order idle 20 minutes; the handles for the late cat wands 8 h 45 min.
    const decision = luna(
      withThreshold(
        {
          ...input,
          orders: [...input.orders, kit],
          plates: input.plates.filter((plate) => plate.id !== HANDLE_AND_BASE.id),
        },
        0,
      ),
      { atRisk: new Set(['cat-wands']) },
    );
    const clips = decision.passedOver.find((e) => e.option.plateId === 'clips-a');
    expect(decision.chosen.plateId).toBe('wand-handles');
    expect(decision.rule).toBe('deadline');
    expect(clips?.option.costS).toBeLessThan(decision.chosen.costS);
    expect(clips?.option.onlyAtRisk).toBe(false);
  });

  it('a reservation consumes every order in its allocation', () => {
    const input = kitPlates();
    const reserved = withPrinter(input, 'luna', {
      state: {
        kind: 'reserved',
        plateId: 'handle-and-base',
        orderId: 'cat-wands',
        allocation: [
          { orderId: 'cat-wands', parts: { handle: 1 } },
          { orderId: 'scratching-posts', parts: { base: 1 } },
        ],
        heatAt: exampleTime('19:50'),
        printAt: exampleTime('20:00'),
        endsAt: exampleTime('22:30'),
        awaitsConfirmation: false,
        confirmedAt: null,
        preheatSentAt: exampleTime('19:50'),
      },
    });
    const decisions = byPrinter(decide(reserved));
    expect(decisions.get('luna')).toBeUndefined();
    expect(decisions.get('tiger')).toMatchObject({ kind: 'wait', reason: 'no_demand' });
  });

  it('a reservation with an empty allocation consumes nothing', () => {
    const input = kitPlates();
    const reserved = withPrinter(input, 'luna', {
      state: {
        kind: 'reserved',
        plateId: 'handle-and-base',
        orderId: 'cat-wands',
        allocation: [],
        heatAt: exampleTime('19:50'),
        printAt: exampleTime('20:00'),
        endsAt: exampleTime('22:30'),
        awaitsConfirmation: false,
        confirmedAt: null,
        preheatSentAt: exampleTime('19:50'),
      },
    });
    expect(byPrinter(decide(reserved)).get('tiger')?.kind).toBe('start');
  });

  it('a choice consumes every order before the next printer chooses', () => {
    // Luna may print only the combined plate, so it has fewer candidates and chooses first.
    const decisions = decide(kitPlates(), {
      allowed: (printerId, plateId) => printerId !== 'luna' || plateId === 'handle-and-base',
    });
    expect(decisions.map((d) => d.printerId)).toEqual(['luna', 'tiger']);
    const first = start(decisions[0]);
    expect(first.chosen.plateId).toBe('handle-and-base');
    expect(first.chosen.allocation).toContainEqual({
      orderId: 'scratching-posts',
      parts: { base: 1 },
    });
    expect(decisions[1]).toMatchObject({ kind: 'wait', reason: 'no_demand' });
  });

  it('the lookahead sees what every share consumed', () => {
    // A one-handle plate, as long as the combined one; after the combined plate the base is
    // printed, so the plate likely to follow is the one without a surplus.
    const input = handlesOnly(2);
    const decision = luna(
      {
        ...input,
        plates: input.plates.map((plate) =>
          plate.id === WAND_HANDLES.id
            ? { ...plate, durationS: HANDLE_AND_BASE.durationS, yields: { handle: 1 } }
            : plate,
        ),
      },
      { lookahead: true },
    );
    expect(decision.chosen.plateId).toBe('handle-and-base');
    expect(decision.chosen.followUp?.plateId).toBe('wand-handles');
  });
});
