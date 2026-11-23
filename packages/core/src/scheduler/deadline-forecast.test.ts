import { describe, expect, it } from 'vitest';
import type { PrintBlock } from '../blocks/model.ts';
import { forecastDeadlines, nextAtRisk } from './deadline-forecast.ts';
import { anyColour } from './fixtures/filament.ts';
import { CAT_WANDS, kitPlates, SCRATCHING_POSTS } from './fixtures/kit-plates.ts';
import { exampleTime, workedExample } from './fixtures/worked-example.ts';
import type { SchedulerInput } from './model.ts';

/**
 * The least CPU time of five runs, in ms. The forecast blocks the scheduler loop while it runs, so
 * its cost is what counts. CPU time leaves out the time the process waited for a core on a busy
 * machine, and the least of five leaves out a garbage collection or the first, unoptimised run.
 */
function leastCpuMs(run: () => void): number {
  let least = Number.POSITIVE_INFINITY;
  for (let i = 0; i < 5; i += 1) {
    const before = process.cpuUsage();
    run();
    const used = process.cpuUsage(before);
    least = Math.min(least, (used.user + used.system) / 1000);
  }
  return least;
}

/**
 * The draft's simulation (scheduler draft 12.3) on the worked example's farm: 200 cat wand kits,
 * 400 mouse shells and ten scratching post bases due at 20:00 on the second day; the operator works
 * 08:00 to 18:00, drops by at 20:00 and 22:00 on the first evening and at 22:00 on the second.
 */
function draftScenario(): SchedulerInput {
  const input = workedExample(exampleTime('08:00'));
  const at = (from: string, to: string, days = 0) => ({
    locationId: 'farm',
    userId: 'whiskers',
    from: exampleTime(from, days),
    to: exampleTime(to, days),
  });
  return {
    ...input,
    orders: [
      {
        ...(input.orders[0] as SchedulerInput['orders'][number]),
        demand: anyColour({ handle: 200 }),
      },
      {
        ...(input.orders[1] as SchedulerInput['orders'][number]),
        demand: anyColour({ 'mouse-shell': 400 }),
      },
      {
        ...(input.orders[2] as SchedulerInput['orders'][number]),
        demand: anyColour({ 'post-base': 10 }),
        deadline: exampleTime('20:00', 1),
      },
    ],
    presence: [
      at('08:00', '18:00'),
      at('20:00', '20:20'),
      at('22:00', '22:20'),
      at('08:00', '18:00', 1),
      at('22:00', '22:20', 1),
      at('08:00', '18:00', 2),
      at('08:00', '18:00', 3),
    ],
  };
}

describe('the deadline forecast', () => {
  it("the draft's scenario flags the scratching posts on the first morning", () => {
    const forecast = forecastDeadlines(draftScenario());
    expect(forecast.get('posts')?.misses).toBe(true);
    expect(nextAtRisk(new Set(), forecast)).toEqual(new Set(['posts']));
  });

  it('three runs in a row give the same at-risk set', () => {
    const input = draftScenario();
    let atRisk = new Set<string>();
    const sets: string[][] = [];
    for (let i = 0; i < 3; i += 1) {
      atRisk = nextAtRisk(atRisk, forecastDeadlines(input, { atRisk }));
      sets.push([...atRisk].sort());
    }
    expect(sets).toEqual([['posts'], ['posts'], ['posts']]);
  });

  it('an order without a deadline is never flagged', () => {
    const forecast = forecastDeadlines(draftScenario());
    expect(forecast.has('wands')).toBe(false);
    expect(forecast.has('mice')).toBe(false);
  });

  it('an order nothing can print is flagged with lastPartAt null', () => {
    const input = draftScenario();
    const forecast = forecastDeadlines({
      ...input,
      orders: [
        {
          id: 'gold',
          name: 'Golden bells',
          queueId: 'toys',
          priority: 1,
          deadline: exampleTime('20:00', 1),
          standing: false,
          runoutIdleMaxS: null,
          demand: anyColour({ bell: 3 }),
        },
      ],
    });
    expect(forecast.get('gold')).toEqual({
      lastPartAt: null,
      deadline: exampleTime('20:00', 1),
      misses: true,
    });
  });

  it('an order due in five days with ample capacity is not at risk', () => {
    const input = draftScenario();
    const presence = [0, 1, 2, 3, 4, 5].map((days) => ({
      locationId: 'farm',
      userId: 'whiskers',
      from: exampleTime('08:00', days),
      to: exampleTime('20:00', days),
    }));
    const forecast = forecastDeadlines({
      ...input,
      presence,
      orders: [
        {
          ...(input.orders[2] as SchedulerInput['orders'][number]),
          demand: anyColour({ 'post-base': 4 }),
          deadline: exampleTime('20:00', 5),
        },
      ],
    });
    expect(forecast.get('posts')?.misses).toBe(false);
    expect(forecast.get('posts')?.lastPartAt).not.toBeNull();
  });

  it('the margin flags an order that would make it by an hour with 20% of a day of work left', () => {
    const input = draftScenario();
    // One post base on Socks alone, from 08:00: pre-heat 10 min, ends 18:10 — but nobody is there
    // after 18:00, so it is cleared the next morning; the last part lands at 18:10.
    const lone = {
      ...input,
      printers: input.printers.filter((printer) => printer.id === 'socks'),
      orders: [
        {
          ...(input.orders[2] as SchedulerInput['orders'][number]),
          demand: anyColour({ 'post-base': 1 }),
          deadline: exampleTime('19:10'),
        },
      ],
    };
    const tight = forecastDeadlines(lone).get('posts');
    expect(tight?.lastPartAt).toEqual(exampleTime('18:10'));
    // 10 h of work left, 20% of it is 2 h: landing an hour early is not enough.
    expect(tight?.misses).toBe(true);
    expect(forecastDeadlines({ ...lone, deadlineMarginShare: 0 }).get('posts')?.misses).toBe(false);
  });

  it('the replay ends at the latest deadline plus a day', () => {
    const input = draftScenario();
    const forecast = forecastDeadlines({
      ...input,
      orders: [
        {
          ...(input.orders[2] as SchedulerInput['orders'][number]),
          demand: anyColour({ 'post-base': 400 }),
          deadline: exampleTime('20:00'),
        },
      ],
    });
    expect(forecast.get('posts')).toMatchObject({ lastPartAt: null, misses: true });
  });

  it.skipIf(process.env.CI !== undefined)(
    'the forecast of the worked example runs under 200 ms',
    () => {
      const input = workedExample();
      const timed = {
        ...input,
        orders: input.orders.map((order) => ({ ...order, deadline: exampleTime('20:00', 1) })),
      };
      expect(leastCpuMs(() => forecastDeadlines(timed))).toBeLessThan(200);
    },
  );

  it.skipIf(process.env.CI !== undefined)(
    'the forecast with a nightly block on the whole farm runs under 200 ms',
    () => {
      const nightly: PrintBlock = {
        id: 'nights',
        scope: { kind: 'farm' },
        note: 'neighbours sleep',
        timing: {
          kind: 'weekly',
          stretches: ([1, 2, 3, 4, 5, 6, 7] as const).map((day) => ({
            day,
            from: '22:00',
            to: '07:00',
          })),
        },
        policy: {
          overrunMin: 30,
          preheatBeforeEndMin: 10,
          autoStartAfter: true,
          measurementsAllowed: false,
        },
        announce: { recipients: 'nobody', groupChats: false },
        setById: null,
        setBy: 'whiskers',
        createdAt: exampleTime('08:00'),
        liftedAt: null,
        liftedBy: null,
      };
      const input = draftScenario();
      expect(leastCpuMs(() => forecastDeadlines({ ...input, blocks: [nightly] }))).toBeLessThan(
        200,
      );
    },
  );
});

describe('the deadline forecast with plates for several orders', () => {
  const time = (at: Date | null | undefined) =>
    at == null
      ? null
      : new Intl.DateTimeFormat('en-GB', {
          timeZone: 'Europe/Paris',
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
        }).format(at);

  it('a combined plate brings both orders closer to done in the replay', () => {
    // Tiger is busy until 21:00 and chooses again at the 22:00 visit; by then Luna's "Handle + post
    // base" from 20:00 has given the scratching posts their base.
    const input = kitPlates();
    const forecast = forecastDeadlines({
      ...input,
      orders: [CAT_WANDS, { ...SCRATCHING_POSTS, deadline: exampleTime('20:00', 1) }],
      printers: input.printers.map((printer) =>
        printer.id === 'tiger'
          ? {
              ...printer,
              state: {
                kind: 'busy',
                endsAt: exampleTime('21:00'),
                plateId: null,
                parts: [],
                paused: false,
              },
            }
          : printer,
      ),
    });
    expect(time(forecast.get('scratching-posts')?.lastPartAt)).toBe('22:40');
  });

  it('an order served only by combined plates is not flagged when they finish it in time', () => {
    // Only Luna prints, and only for the cat wands; the scratching posts get their base from
    // "Handle + post base" at 22:40, before 23:30 less the margin of 30 minutes.
    const input = kitPlates();
    const forecast = forecastDeadlines({
      ...input,
      printers: input.printers.filter((printer) => printer.id === 'luna'),
      plates: input.plates.filter((plate) => plate.id !== 'post-bases'),
      orders: [CAT_WANDS, { ...SCRATCHING_POSTS, deadline: exampleTime('23:30') }],
    });
    expect(forecast.get('scratching-posts')).toMatchObject({ misses: false });
    expect(time(forecast.get('scratching-posts')?.lastPartAt)).toBe('22:40');
  });
});
