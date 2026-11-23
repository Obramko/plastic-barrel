import { describe, expect, it } from 'vitest';
import type { BlockedStretch, PrintBlockPolicy } from '../blocks/model.ts';
import { decide } from './decide.ts';
import { describePresenceChange, explain, formatDuration } from './explain.ts';
import { kitPlates } from './fixtures/kit-plates.ts';
import { exampleTime, HANDLES, MICE, POST, workedExample } from './fixtures/worked-example.ts';
import type {
  MeasureDecision,
  Option,
  SchedulerInput,
  StartDecision,
  WaitDecision,
} from './model.ts';

const MIN = 60;
const HOUR = 60 * MIN;

const formatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Paris',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const formatTime = (at: Date) => formatter.format(at);

/** The worked example's farm, with the two people the explanations name. */
const input: SchedulerInput = {
  ...workedExample(),
  people: { day: { name: 'Day shift' }, whiskers: { name: 'Whiskers' } },
};

const POLICY: PrintBlockPolicy = {
  overrunMin: 0,
  preheatBeforeEndMin: 0,
  autoStartAfter: true,
  measurementsAllowed: false,
};

function option(
  partial: Pick<Option, 'plateId' | 'orderId' | 'heatAt' | 'printAt' | 'endsAt'> & Partial<Option>,
): Option {
  return {
    allocation: [{ orderId: partial.orderId, parts: {} }],
    queuePriority: 1,
    orderPriority: 1,
    deadlineAtRisk: false,
    onlyAtRisk: false,
    runoutAt: null,
    clearAt: null,
    visitAt: null,
    visitLatestAt: null,
    idleS: 0,
    followUp: null,
    costS: 0,
    setupS: 0,
    addedVisits: 0,
    visitCostS: 0,
    samePartInVisit: false,
    surplus: 0,
    confirmationReasons: [],
    hassle: 'normal',
    freeTime: false,
    spoolFirst: false,
    spanEndsAt: null,
    kitsShort: 0,
    ...partial,
  };
}

function start(
  partial: Pick<StartDecision, 'printerId' | 'chosen'> & Partial<StartDecision>,
): StartDecision {
  return {
    kind: 'start',
    rule: 'priority',
    passedOver: [],
    powerWaitS: 0,
    thresholdS: 2 * HOUR,
    minReplaceSavingS: 15 * MIN,
    confirmationReasons: [],
    awaitsConfirmation: false,
    frozen: false,
    replaces: null,
    presenceChange: null,
    cancelsPreheat: false,
    stretch: null,
    skipped: [],
    measurementFirst: null,
    measurementSkipped: null,
    farmPlan: null,
    ...partial,
  };
}

describe('formatDuration', () => {
  it('reads minutes, hours and both, rounding down', () => {
    expect(formatDuration(10 * MIN)).toBe('10 min');
    expect(formatDuration(0)).toBe('0 min');
    expect(formatDuration(8 * HOUR + 25 * MIN)).toBe('8 h 25 min');
    expect(formatDuration(HOUR)).toBe('1 h');
    expect(formatDuration(HOUR + 59 * MIN + 30)).toBe('1 h 59 min');
  });
});

describe('describePresenceChange', () => {
  it('names the person, or the staffed hours when nobody is named', () => {
    expect(
      describePresenceChange(
        { kind: 'stay_until', userId: 'day', locationId: 'farm', until: exampleTime('23:45') },
        input,
        formatTime,
      ),
    ).toBe('Day shift stays until 23:45');
    expect(
      describePresenceChange(
        { kind: 'leave_at', userId: 'day', locationId: 'farm', at: exampleTime('18:00') },
        input,
        formatTime,
      ),
    ).toBe('Day shift leaves at 18:00');
    expect(
      describePresenceChange(
        {
          kind: 'coming',
          userId: 'day',
          locationId: 'farm',
          from: exampleTime('10:00'),
          to: exampleTime('20:00'),
        },
        input,
        formatTime,
      ),
    ).toBe('Day shift comes 10:00 to 20:00');
    expect(
      describePresenceChange(
        {
          kind: 'not_coming',
          userId: 'day',
          locationId: 'farm',
          from: exampleTime('10:00'),
          to: exampleTime('20:00'),
        },
        input,
        formatTime,
      ),
    ).toBe('Day shift is not coming 10:00 to 20:00');
    expect(
      describePresenceChange(
        {
          kind: 'not_coming',
          userId: null,
          locationId: 'farm',
          from: exampleTime('10:00'),
          to: exampleTime('20:00'),
        },
        input,
        formatTime,
      ),
    ).toBe('no staffed hours from 10:00 to 20:00');
  });
});

describe('explain (spec 11.2)', () => {
  it("Luna's decision: a swap that saves idle time, with the power wait", () => {
    const decision = start({
      printerId: 'luna',
      chosen: option({
        plateId: MICE.id,
        orderId: 'mice',
        queuePriority: 2,
        orderPriority: 1,
        heatAt: exampleTime('20:10'),
        printAt: exampleTime('20:20'),
        endsAt: exampleTime('21:50'),
        clearAt: exampleTime('22:00'),
        visitAt: exampleTime('22:00'),
        idleS: 10 * MIN,
        followUp: {
          plateId: POST.id,
          orderId: 'posts',
          heatAt: exampleTime('22:00'),
          endsAt: exampleTime('08:20', 1),
          clearAt: exampleTime('08:20', 1),
          visitAt: exampleTime('08:20', 1),
          idleS: 0,
        },
      }),
      rule: 'idle_swap',
      powerWaitS: 10 * MIN,
      passedOver: [
        {
          option: option({
            plateId: HANDLES.id,
            orderId: 'wands',
            heatAt: exampleTime('20:00'),
            printAt: exampleTime('20:10'),
            endsAt: exampleTime('23:35'),
            clearAt: exampleTime('08:00', 1),
            visitAt: exampleTime('08:00', 1),
            idleS: 8 * HOUR + 25 * MIN,
          }),
          reason: 'swapped_out',
          savedS: 8 * HOUR + 15 * MIN,
        },
      ],
    });
    expect(explain(decision, input, formatTime)).toEqual([
      'Luna: Laser mouse shells x8 (Laser mice, priority 2.1), pre-heat at 20:10',
      'ends 21:50, cleared 22:00 (idle 10 min)',
      'then likely Scratching post base until 08:20 (idle 0 min)',
      'waits 10 min for a power slot in Inverter',
      'skipped Wand handles x4 (Cat wands, priority 1.1): would end at 23:35 and idle 8 h 25 min; this choice saves 8 h 15 min',
    ]);
  });

  it("Ginger's decision: a free swap, so the passed-over plate still clears at the same visit", () => {
    const decision = start({
      printerId: 'ginger',
      chosen: option({
        plateId: MICE.id,
        orderId: 'mice',
        queuePriority: 2,
        orderPriority: 1,
        heatAt: exampleTime('20:00'),
        printAt: exampleTime('20:10'),
        endsAt: exampleTime('21:40'),
        clearAt: exampleTime('22:00'),
        visitAt: exampleTime('22:00'),
        idleS: 20 * MIN,
        followUp: {
          plateId: HANDLES.id,
          orderId: 'wands',
          heatAt: exampleTime('22:00'),
          endsAt: exampleTime('01:25', 1),
          clearAt: exampleTime('08:00', 1),
          visitAt: exampleTime('08:00', 1),
          idleS: 6 * HOUR + 35 * MIN,
        },
      }),
      rule: 'free_swap',
      passedOver: [
        {
          option: option({
            plateId: HANDLES.id,
            orderId: 'wands',
            heatAt: exampleTime('22:00'),
            printAt: exampleTime('22:10'),
            endsAt: exampleTime('01:25', 1),
            clearAt: exampleTime('08:00', 1),
            visitAt: exampleTime('08:00', 1),
            idleS: 6 * HOUR + 35 * MIN,
          }),
          reason: 'swapped_out',
          savedS: 0,
        },
      ],
    });
    expect(explain(decision, input, formatTime)).toEqual([
      'Ginger: Laser mouse shells x8 (Laser mice, priority 2.1), pre-heat at 20:00',
      'ends 21:40, cleared 22:00 (idle 20 min)',
      'then likely Wand handles x4 until 01:25 (idle 6 h 35 min)',
      'skipped Wand handles x4 (Cat wands, priority 1.1): still cleared at 08:00 after this plate',
    ]);
  });

  it("Tiger's reservation changed after a presence change", () => {
    const decision = start({
      printerId: 'tiger',
      chosen: option({
        plateId: HANDLES.id,
        orderId: 'wands',
        heatAt: exampleTime('20:10'),
        printAt: exampleTime('20:20'),
        endsAt: exampleTime('23:35'),
        clearAt: exampleTime('00:00', 1),
        visitAt: exampleTime('00:00', 1),
        idleS: 25 * MIN,
      }),
      replaces: { plateId: POST.id, orderId: 'posts' },
      presenceChange: {
        kind: 'stay_until',
        userId: 'day',
        locationId: 'farm',
        until: exampleTime('23:45'),
      },
    });
    expect(explain(decision, input, formatTime)).toContain(
      'changed from Scratching post base after a presence change: Day shift stays until 23:45',
    );
  });

  it("Tiger's plate left out for a print block", () => {
    const stretch: BlockedStretch = {
      from: exampleTime('22:00'),
      to: exampleTime('07:00', 1),
      blockIds: ['neighbours'],
      notes: ['neighbours sleep'],
      policy: POLICY,
    };
    const decision = start({
      printerId: 'tiger',
      chosen: option({
        plateId: MICE.id,
        orderId: 'mice',
        queuePriority: 2,
        orderPriority: 1,
        heatAt: exampleTime('20:00'),
        printAt: exampleTime('20:10'),
        endsAt: exampleTime('21:40'),
        clearAt: exampleTime('22:00'),
        visitAt: exampleTime('22:00'),
        idleS: 20 * MIN,
      }),
      stretch,
      skipped: [
        { plateId: POST.id, orderId: 'posts', endsAt: exampleTime('06:10', 1) },
        { plateId: HANDLES.id, orderId: 'wands', endsAt: exampleTime('23:25') },
      ],
    });
    expect(explain(decision, input, formatTime)).toContain(
      'left out for print block 22:00 to 07:00 (neighbours sleep): Scratching post base would end 06:10; Wand handles x4 would end 23:25',
    );
  });
});

describe('explain (new lines)', () => {
  const base = {
    printerId: 'tiger',
    chosen: option({
      plateId: MICE.id,
      orderId: 'mice',
      queuePriority: 2,
      orderPriority: 1,
      heatAt: exampleTime('20:50'),
      printAt: exampleTime('21:00'),
      endsAt: exampleTime('22:30'),
      clearAt: exampleTime('23:00'),
      visitAt: exampleTime('23:00'),
      idleS: 30 * MIN,
    }),
  };

  it('a measurement in front of the plate reads its length', () => {
    const decision = start({
      ...base,
      rule: 'measurement_first',
      measurementFirst: { at: exampleTime('20:00'), endsAt: exampleTime('20:35') },
    });
    expect(explain(decision, input, formatTime)).toContain('measured first, 35 min');
  });

  it('a measurement that would add idle time is skipped with the reason', () => {
    const decision = start({ ...base, measurementSkipped: 'would_add_idle' });
    expect(explain(decision, input, formatTime)).toContain(
      'measurement skipped: would add idle time',
    );
  });

  it('a frozen plate says a better one is only a hint', () => {
    const decision = start({ ...base, rule: 'frozen', frozen: true });
    expect(explain(decision, input, formatTime)).toContain(
      'plate frozen by a confirmation; a better plate is available',
    );
  });

  it('a deadline decision names the deadline, not the saving, for a passed-over plate', () => {
    const decision = start({
      printerId: 'tiger',
      chosen: option({
        plateId: HANDLES.id,
        orderId: 'wands',
        deadlineAtRisk: true,
        heatAt: exampleTime('20:10'),
        printAt: exampleTime('20:20'),
        endsAt: exampleTime('23:35'),
        clearAt: exampleTime('00:00', 1),
        visitAt: exampleTime('00:00', 1),
      }),
      rule: 'deadline',
      thresholdS: 2 * HOUR,
      passedOver: [
        {
          option: option({
            plateId: MICE.id,
            orderId: 'mice',
            queuePriority: 2,
            orderPriority: 1,
            heatAt: exampleTime('20:00'),
            printAt: exampleTime('20:10'),
            endsAt: exampleTime('21:40'),
            clearAt: exampleTime('22:00'),
            visitAt: exampleTime('22:00'),
          }),
          reason: 'lower_priority',
          savedS: 30 * MIN,
        },
      ],
    });
    const lines = explain(decision, input, formatTime);
    expect(lines).toContain('kept deadline over Laser mouse shells x8 (Laser mice, priority 2.1)');
    expect(lines.join('\n')).not.toContain('would save only');
  });

  it('a waiting printer gives one plain line', () => {
    const decision: WaitDecision = { printerId: 'socks', kind: 'wait', reason: 'no_filament' };
    expect(explain(decision, input, formatTime)).toEqual(['Socks: waits: no filament loaded']);
  });

  it('a measuring printer gives one plain line', () => {
    const decision: MeasureDecision = {
      printerId: 'tiger',
      kind: 'measure',
      at: exampleTime('20:00'),
      endsAt: exampleTime('20:35'),
      reason: 'nothing_to_print',
    };
    expect(explain(decision, input, formatTime)).toEqual([
      'Tiger: measures its bed from 20:00 to 20:35 (nothing to print)',
    ]);
  });
});

describe('explanations of plates for several orders', () => {
  const kits = { ...kitPlates(), printers: kitPlates().printers.filter((p) => p.id === 'luna') };
  const lunaLines = (atRisk: string[] = []) => {
    const [decision] = decide(kits, { lookahead: false, atRisk: new Set(atRisk) });
    if (decision === undefined) throw new Error('no decision');
    return explain(decision, kits, formatTime);
  };

  it('a plate for two orders names both, lead first', () => {
    expect(lunaLines()[0]).toBe(
      'Luna: Handle + post base (Cat wands, priority 1.1; Scratching posts, priority 2.1), pre-heat at 20:00',
    );
  });

  it('an order at risk is marked in a combined label', () => {
    expect(lunaLines(['cat-wands'])).toContain(
      'kept deadline over Handle + post base (Cat wands, priority 1.1, deadline at risk; Scratching posts, priority 2.1)',
    );
    expect(lunaLines(['cat-wands', 'scratching-posts'])[0]).toBe(
      'Luna: Handle + post base (Cat wands, priority 1.1, deadline at risk; Scratching posts, priority 2.1, deadline at risk), pre-heat at 20:00',
    );
  });
});
