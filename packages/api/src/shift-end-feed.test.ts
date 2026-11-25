import {
  createFarmHooks,
  FakeClock,
  FakeScheduler,
  type FarmAction,
  type SchedulerInput,
  type SchedulerPrinterState,
} from '@plastic-barrel/core';
import { exampleTime as t, workedExample } from '@plastic-barrel/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { ShiftEndFeed } from './shift-end-feed.ts';
import { ShiftEndQuestions } from './shift-end-questions.ts';
import { MemoryQuestions } from './shift-end-test-support.ts';

const MIN = 60_000;

const busy = (endsAt: Date): SchedulerPrinterState => ({
  kind: 'busy',
  endsAt,
  plateId: 'handles',
  parts: ['handle'],
  paused: false,
  needsSpool: false,
});

/**
 * Ann works 09:00 to 18:00, maybe until 22:00, alone at the farm; Mittens prints until 18:30. No
 * scheduler decides anything: the feed reads the farm as the visit forecast does.
 */
function farmAt(now: Date): SchedulerInput {
  const input = workedExample(now);
  return {
    ...input,
    presence: [
      {
        locationId: 'farm',
        userId: 'ann',
        from: t('09:00'),
        to: t('18:00'),
        latestEnd: t('22:00'),
      },
      { locationId: 'farm', userId: 'ann', from: t('09:00', 1), to: t('18:00', 1) },
    ],
    people: { ann: { name: 'Ann' }, bob: { name: 'Bob' } },
    printers: input.printers.map((p) =>
      p.id === 'mittens' ? { ...p, state: busy(t('18:30')) } : p,
    ),
  };
}

function setup() {
  const clock = new FakeClock(t('13:00'));
  const timers = new FakeScheduler(clock);
  const hooks = createFarmHooks();
  const repo = new MemoryQuestions();
  const stays: Array<{ userId: string; until: Date }> = [];
  const questions = new ShiftEndQuestions({
    questions: repo,
    clock,
    timers,
    settings: { effective: async () => ({ shiftEndAskLeadMin: 180 }) as never },
    stayUntil: async (userId, _locationId, until) => {
      stays.push({ userId, until });
    },
  });
  const reads = vi.fn(async () => farmAt(clock.now()));
  const feed = new ShiftEndFeed({
    hooks,
    input: reads,
    visitOptions: async () => ({}),
    questions,
    timers,
    onError: (error) => {
      throw error;
    },
  });
  return { clock, timers, hooks, repo, questions, reads, feed, stays };
}

/** A clear or a confirmed check on Mittens at `at`, by `userId` through `via`. */
function action(at: Date, userId: string | null, overrides: Partial<FarmAction> = {}): FarmAction {
  return {
    id: `action-${at.getTime()}`,
    kind: 'plate_cleared',
    printerId: 'mittens',
    printerName: 'Mittens',
    locationId: 'farm',
    runId: null,
    userId,
    via: userId === null ? 'printer' : 'bot',
    at,
    ...overrides,
  };
}

describe('ShiftEndFeed', () => {
  it('asks Ann in the chat at 15:00, three hours before her end, with no scheduler at all', async () => {
    const { timers, questions, feed } = setup();
    feed.start();
    // The first read waits for the first tick, at 13:05.
    await timers.advance(5 * MIN);
    await feed.idle();
    expect(questions.open('ann').map((q) => q.view?.choices.map((c) => c.printerIds))).toEqual([
      [[], ['mittens']],
    ]);
    expect(questions.asked()).toEqual([]);
    await timers.advance(114 * MIN);
    expect(questions.asked()).toEqual([]);
    await timers.advance(MIN);
    expect(questions.asked().map((q) => [q.row.askedAt, q.row.waitsUntil])).toEqual([
      [t('15:00'), null],
    ]);
    await feed.stop();
  });

  it('reads the farm every five minutes from the start and on presence, run, clear and block changes', async () => {
    const { timers, hooks, reads, feed } = setup();
    feed.start();
    // Nothing at the start: the stored questions are back already, and the first tick reads.
    expect(reads).toHaveBeenCalledTimes(0);
    await timers.advance(5 * MIN);
    expect(reads).toHaveBeenCalledTimes(1);
    await timers.advance(5 * MIN);
    expect(reads).toHaveBeenCalledTimes(2);
    await hooks.presenceChanged.promise({ locationId: 'farm' } as never);
    await hooks.runChanged.promise({ runId: 'run-1', printerId: 'mittens' });
    await hooks.plateCleared.promise({ printers: [], by: null, via: 'web' } as never);
    await hooks.blockChanged.promise({ blockId: 'block-1' });
    await feed.idle();
    expect(reads.mock.calls.length).toBeGreaterThanOrEqual(3);
    await feed.stop();
  });

  it('never runs two reads at once, and runs once more after changes that came meanwhile', async () => {
    const { hooks, reads, feed } = setup();
    let running = 0;
    let most = 0;
    reads.mockImplementation(async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return farmAt(t('13:00'));
    });
    feed.start();
    await hooks.runChanged.promise({ runId: 'run-1', printerId: 'mittens' });
    await hooks.runChanged.promise({ runId: 'run-2', printerId: 'socks' });
    await hooks.blockChanged.promise({ blockId: 'block-1' });
    await feed.idle();
    expect(most).toBe(1);
    expect(reads).toHaveBeenCalledTimes(2);
    await feed.stop();
  });

  it('stops reading and clears its timer on stop', async () => {
    const { timers, hooks, reads, feed } = setup();
    feed.start();
    await feed.stop();
    const before = reads.mock.calls.length;
    await hooks.runChanged.promise({ runId: 'run-1', printerId: 'mittens' });
    await timers.advance(10 * MIN);
    expect(reads).toHaveBeenCalledTimes(before);
  });
});

describe('ShiftEndFeed: "Are you at the farm?" (notifications design 6, plan 3.6)', () => {
  /** Bob has no schedule; the clock stands at `hhmm` when he acts. */
  async function act(
    ctx: ReturnType<typeof setup>,
    at: Date,
    userId: string | null = 'bob',
    overrides: Partial<FarmAction> = {},
  ) {
    ctx.clock.set(at);
    await ctx.hooks.actionRecorded.promise(action(at, userId, overrides));
    await ctx.feed.idle();
  }
  const bobAsked = (ctx: ReturnType<typeof setup>) =>
    ctx.questions
      .asked()
      .filter((q) => q.row.userId === 'bob')
      .map((q) => [q.row.asks, q.view?.kind]);

  it('Bob, with no schedule, clearing at 20:00 is asked once, and his clear at 20:05 asks nothing', async () => {
    const ctx = setup();
    await act(ctx, t('20:00'));
    expect(bobAsked(ctx)).toEqual([[1, 'off_shift']]);
    expect(ctx.questions.open('bob')[0]?.view?.choices.map((c) => c.until)).toEqual([
      t('21:00'),
      t('22:00'),
    ]);
    await act(ctx, t('20:05'));
    expect(bobAsked(ctx)).toEqual([[1, 'off_shift']]);
  });

  it('Until 22:00 says he stays and closes the question for the day', async () => {
    const ctx = setup();
    await act(ctx, t('20:00'));
    expect(
      await ctx.questions.answer('bob', 'farm', { kind: 'time', until: t('22:00') }, 'bot'),
    ).toBe(true);
    expect(ctx.stays).toEqual([{ userId: 'bob', until: t('22:00') }]);
    await act(ctx, t('22:30'));
    expect(bobAsked(ctx)).toEqual([[1, 'off_shift']]);
  });

  it('Leaving now closes it for the day; silence lets a clear an hour later ask again', async () => {
    const leaving = setup();
    await act(leaving, t('19:00'));
    await leaving.questions.answer('bob', 'farm', { kind: 'stop_today' }, 'bot');
    await act(leaving, t('21:00'));
    expect(bobAsked(leaving)).toEqual([[1, 'off_shift']]);
    expect(leaving.stays).toEqual([]);

    const silent = setup();
    await act(silent, t('19:00'));
    await act(silent, t('19:50'));
    expect(bobAsked(silent)).toEqual([[1, 'off_shift']]);
    await act(silent, t('20:10'));
    expect(bobAsked(silent)).toEqual([[2, 'off_shift']]);
  });

  it('a confirmed check asks too, and a clear the next day asks again', async () => {
    const ctx = setup();
    await act(ctx, t('20:00'), 'bob', { kind: 'check_confirmed' });
    await ctx.questions.answer('bob', 'farm', { kind: 'time', until: t('21:00') }, 'bot');
    await act(ctx, t('20:00', 1));
    expect(bobAsked(ctx)).toEqual([[1, 'off_shift']]);
    expect(ctx.repo.rows.filter((row) => row.userId === 'bob').map((row) => row.day)).toHaveLength(
      2,
    );
  });

  it('a clear inside the shift, from the printer, or a spool replaced asks nobody', async () => {
    const ctx = setup();
    await act(ctx, t('13:00'), 'ann');
    await act(ctx, t('20:00'), null);
    await act(ctx, t('20:00'), 'bob', { kind: 'spool_replaced' });
    expect(ctx.questions.asked()).toEqual([]);
  });

  it('the question shows in the app until its latest end, beside the feed of open ends', async () => {
    const ctx = setup();
    ctx.feed.start();
    await act(ctx, t('20:00'));
    await ctx.timers.advance(5 * MIN);
    await ctx.feed.idle();
    expect(ctx.questions.open('bob').map((q) => q.view?.kind)).toEqual(['off_shift']);
    ctx.clock.set(t('00:01', 1));
    expect(ctx.questions.open('bob')).toEqual([]);
    await ctx.feed.stop();
  });
});
