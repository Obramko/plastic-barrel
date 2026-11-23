import {
  createFarmHooks,
  FakeClock,
  FakeScheduler,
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
    people: { ann: { name: 'Ann' } },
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
  const questions = new ShiftEndQuestions({
    questions: repo,
    clock,
    timers,
    settings: { effective: async () => ({ shiftEndAskLeadMin: 180 }) as never },
    stayUntil: async () => {},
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
  return { clock, timers, hooks, repo, questions, reads, feed };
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
