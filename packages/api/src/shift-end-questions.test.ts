import { FakeClock, FakeScheduler, type ShiftEndView } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { ShiftEndQuestions } from './shift-end-questions.ts';
import { MemoryQuestions } from './shift-end-test-support.ts';

const ZONE = 'Europe/Paris';
/** Friday 6 November 2026, Paris time (UTC+1). */
const at = (hhmm: string) => new Date(`2026-11-06T${hhmm}:00+01:00`);

/** Ann at the farm, maybe until 23:00; the visit at 19:20 clears Mittens when `dependent`. */
function view(dependent = ['mittens']): ShiftEndView {
  return {
    kind: 'shift_end',
    userId: 'ann',
    locationId: 'farm',
    earliestEnd: at('18:00'),
    latestEnd: at('23:00'),
    dependent,
    choices: [
      { until: at('18:00'), printerIds: [] },
      { until: at('19:20'), printerIds: dependent },
    ],
  };
}

const input = { zones: { farm: ZONE } };

function setup(options: { leadMin?: number } = {}) {
  const clock = new FakeClock(at('09:00'));
  const repo = new MemoryQuestions();
  const stays: Array<{ userId: string; until: Date; via: string }> = [];
  const questions = new ShiftEndQuestions({
    questions: repo,
    clock,
    settings: {
      effective: async () => ({ shiftEndAskLeadMin: options.leadMin ?? 180 }) as never,
    },
    stayUntil: async (userId, _locationId, until, via) => {
      stays.push({ userId, until, via });
    },
  });
  /** The open ends as the farm saw them at `hhmm`. */
  const run = async (hhmm: string, views: ShiftEndView[] = [view()]) => {
    clock.set(at(hhmm));
    await questions.update(views, input);
  };
  return { clock, repo, questions, stays, run };
}

describe('ShiftEndQuestions (shift-end spec 4, 7)', () => {
  it('shows Ann the question at 09:00 and does not ask in the chat yet', async () => {
    const { questions, repo, run } = setup();
    await run('09:00');
    expect(repo.rows).toMatchObject([{ userId: 'ann', day: '2026-11-06', asks: 0 }]);
    expect(questions.open('ann').map((q) => q.view?.choices.length)).toEqual([2]);
    expect(questions.asked()).toEqual([]);
  });

  it('asks at 15:00, three hours before her end, and nobody waits for the answer', async () => {
    const { questions, run } = setup();
    await run('14:59');
    expect(questions.asked()).toEqual([]);
    await run('15:00');
    expect(questions.asked().map((q) => [q.row.asks, q.row.waitsUntil])).toEqual([[1, null]]);
  });

  it('does not ask while nothing depends on the answer', async () => {
    const { questions, run } = setup();
    await run('15:00', [view([])]);
    expect(questions.asked()).toEqual([]);
  });

  it('Until 19:20 says she stays and closes the question for the day', async () => {
    const { questions, run, stays } = setup();
    await run('15:00');
    expect(await questions.answer('ann', 'farm', { kind: 'time', until: at('19:20') }, 'bot')).toBe(
      true,
    );
    expect(stays).toEqual([{ userId: 'ann', until: at('19:20'), via: 'bot' }]);
    expect(questions.closed('ann', 'farm', at('15:05'))).toBe(true);
    expect(questions.open('ann')).toEqual([]);
    expect(questions.asked()[0]?.row).toMatchObject({ answer: 'time', answeredVia: 'bot' });
  });

  it("after Don't know yet the chat asks again no sooner than an hour later", async () => {
    const { questions, run } = setup();
    await run('15:00');
    await questions.answer('ann', 'farm', { kind: 'unknown' }, 'bot');
    expect(questions.closed('ann', 'farm', at('15:02'))).toBe(false);
    await run('15:40');
    expect(questions.asked()[0]?.row.asks).toBe(1);
    await run('16:00');
    expect(questions.asked()[0]?.row.asks).toBe(2);
  });

  it('asks at most three times a day', async () => {
    const { questions, run } = setup();
    for (const hhmm of ['15:00', '16:00', '17:00', '18:00']) await run(hhmm);
    expect(questions.asked()[0]?.row.asks).toBe(3);
  });

  it("Don't ask today closes the question", async () => {
    const { questions, run } = setup();
    await run('09:00');
    await questions.answer('ann', 'farm', { kind: 'stop_today' }, 'web');
    expect(questions.closed('ann', 'farm', at('09:01'))).toBe(true);
    expect(questions.open('ann')).toEqual([]);
  });

  it('answers false for a person with no question today', async () => {
    const { questions } = setup();
    expect(await questions.answer('bob', 'farm', { kind: 'unknown' }, 'web')).toBe(false);
  });

  it('keeps the questions across a restart, and a wait from before the upgrade holds nothing', async () => {
    const first = setup();
    await first.run('15:00');
    // The old scheduler waited for the answer until 15:15.
    const [row] = first.repo.rows;
    if (row !== undefined) row.waitsUntil = at('15:15');
    const stays: Date[] = [];
    const again = new ShiftEndQuestions({
      questions: first.repo,
      clock: first.clock,
      settings: { effective: async () => ({ shiftEndAskLeadMin: 180 }) as never },
      stayUntil: async (_userId, _locationId, until) => {
        stays.push(until);
      },
    });
    await again.start();
    first.clock.set(at('15:05'));
    expect(again.asked().map((q) => q.row.asks)).toEqual([1]);
    expect(await again.answer('ann', 'farm', { kind: 'time', until: at('19:20') }, 'web')).toBe(
      true,
    );
    expect(stays).toEqual([at('19:20')]);
    expect(again.closed('ann', 'farm', at('15:05'))).toBe(true);
  });
});

describe('ShiftEndQuestions on its own timer', () => {
  function timed() {
    const clock = new FakeClock(at('09:00'));
    const timers = new FakeScheduler(clock);
    const repo = new MemoryQuestions();
    const questions = new ShiftEndQuestions({
      questions: repo,
      clock,
      timers,
      settings: { effective: async () => ({ shiftEndAskLeadMin: 180 }) as never },
      stayUntil: async () => {},
    });
    const run = async (hhmm: string, views = [view()]) => {
      clock.set(at(hhmm));
      await questions.update(views, input);
    };
    return { clock, timers, repo, questions, run };
  }

  it('asks Ann at 15:00 with one update at 14:50, as updates at 14:59 and 15:00 do', async () => {
    const byRuns = setup();
    await byRuns.run('14:59');
    await byRuns.run('15:00');
    const byTimer = timed();
    await byTimer.run('14:50');
    expect(byTimer.questions.asked()).toEqual([]);
    await byTimer.timers.advance(10 * 60_000);
    expect(byTimer.questions.asked().map((q) => q.row.askedAt)).toEqual(
      byRuns.questions.asked().map((q) => q.row.askedAt),
    );
    expect(byTimer.questions.asked().map((q) => q.row.askedAt)).toEqual([at('15:00')]);
  });

  it("asks again an hour after Don't know yet, with no update in between", async () => {
    const { clock, timers, questions, run } = timed();
    await run('15:00');
    clock.set(at('15:02'));
    await questions.answer('ann', 'farm', { kind: 'unknown' }, 'bot');
    await timers.advance(at('16:01').getTime() - clock.now().getTime());
    expect(questions.asked()[0]?.row.asks).toBe(1);
    await timers.advance(60_000);
    expect(questions.asked()[0]?.row).toMatchObject({ asks: 2, askedAt: at('16:02') });
  });

  it('sets no timer while nothing depends on the answer, nor without open ends', async () => {
    const { timers, run } = timed();
    await run('09:00', [view([])]);
    expect(timers.pending).toBe(0);
    await run('09:05', []);
    expect(timers.pending).toBe(0);
  });

  it('stops its timer on close', async () => {
    const { timers, questions, run } = timed();
    await run('14:50');
    expect(timers.pending).toBe(1);
    questions.close();
    expect(timers.pending).toBe(0);
  });
});
