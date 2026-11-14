import {
  type Decision,
  FakeClock,
  type SchedulerInput,
  type ShiftEndView,
  type StartDecision,
} from '@plastic-barrel/core';
import type { ShiftEndOutcome, ShiftEndQuestion } from '@plastic-barrel/db';
import { describe, expect, it } from 'vitest';
import { ShiftEndQuestions } from './shift-end-questions.ts';

const ZONE = 'Europe/Paris';
/** Friday 6 November 2026, Paris time (UTC+1). */
const at = (hhmm: string) => new Date(`2026-11-06T${hhmm}:00+01:00`);

/** The repository in memory. */
class MemoryQuestions {
  readonly rows: ShiftEndQuestion[] = [];
  async from(day: string) {
    return this.rows.filter((row) => row.day >= day).map((row) => ({ ...row }));
  }
  async shown(key: { userId: string; locationId: string; day: string }, shownAt: Date) {
    let row = this.rows.find(
      (r) => r.userId === key.userId && r.locationId === key.locationId && r.day === key.day,
    );
    if (row === undefined) {
      row = {
        id: `q${this.rows.length + 1}`,
        ...key,
        shownAt,
        askedAt: null,
        asks: 0,
        waitsUntil: null,
        answer: null,
        answeredAt: null,
        answeredVia: null,
        answeredUntil: null,
        outcome: null,
      };
      this.rows.push(row);
    }
    return { ...row };
  }
  #row(id: string) {
    const row = this.rows.find((r) => r.id === id);
    if (row === undefined) throw new Error(`no row ${id}`);
    return row;
  }
  async asked(id: string, when: Date, waitsUntil: Date | null) {
    Object.assign(this.#row(id), {
      askedAt: when,
      asks: this.#row(id).asks + 1,
      waitsUntil,
      outcome: null,
    });
  }
  async answered(
    id: string,
    answer: {
      answer: ShiftEndQuestion['answer'];
      at: Date;
      via: 'web' | 'bot';
      until: Date | null;
    },
  ) {
    Object.assign(this.#row(id), {
      answer: answer.answer,
      answeredAt: answer.at,
      answeredVia: answer.via,
      answeredUntil: answer.until,
      waitsUntil: null,
    });
  }
  async outcome(id: string, outcome: ShiftEndOutcome) {
    this.#row(id).outcome = outcome;
  }
}

/** Ann at the farm, maybe until 23:00; Mittens depends on her answer when `dependent`. */
function view(dependent = ['mittens']): ShiftEndView {
  return {
    userId: 'ann',
    locationId: 'farm',
    earliestEnd: at('18:00'),
    latestEnd: at('23:00'),
    dependent,
    choices: [
      { until: at('18:00'), printerIds: [] },
      { until: at('19:20'), printerIds: ['socks'] },
    ],
    waitsUntil: null,
  };
}

const input = {
  zones: { farm: ZONE },
  printers: [{ id: 'mittens', name: 'Mittens' }],
  plates: [{ id: 'handles', name: 'Cat wand handle ×6' }],
} as unknown as SchedulerInput;

const startsHandles = new Map<string, Decision>([
  [
    'mittens',
    {
      printerId: 'mittens',
      kind: 'start',
      chosen: { plateId: 'handles', endsAt: at('17:40') },
    } as unknown as StartDecision,
  ],
]);

function setup(options: { waitMin?: number; leadMin?: number } = {}) {
  const clock = new FakeClock(at('09:00'));
  const repo = new MemoryQuestions();
  const stays: Array<{ userId: string; until: Date; via: string }> = [];
  let pokes = 0;
  const questions = new ShiftEndQuestions({
    questions: repo,
    clock,
    settings: {
      farm: async () => ({ shiftEndWaitMin: options.waitMin ?? 15 }),
      effective: async () =>
        ({ shiftEndAskLeadMin: options.leadMin ?? 180, shiftEndWaitMin: 15 }) as never,
    },
    stayUntil: async (userId, _locationId, until, via) => {
      stays.push({ userId, until, via });
    },
    poke: () => {
      pokes += 1;
    },
  });
  /** One decision run seen at `hhmm`. */
  const run = async (
    hhmm: string,
    views: ShiftEndView[] = [view()],
    decisions = startsHandles,
    mode: 'shadow' | 'on' = 'shadow',
  ) => {
    clock.set(at(hhmm));
    await questions.update(views, decisions, input, mode);
  };
  return { clock, repo, questions, stays, run, pokes: () => pokes };
}

describe('ShiftEndQuestions (shift-end spec 4, 5, 7)', () => {
  it('shows Ann the question at 09:00 and does not ask in the chat yet', async () => {
    const { questions, repo, run, pokes } = setup();
    await run('09:00');
    expect(repo.rows).toMatchObject([{ userId: 'ann', day: '2026-11-06', asks: 0 }]);
    expect(questions.waitsFor('ann', 'farm', at('09:00'))).toBeNull();
    expect(questions.open('ann').map((q) => q.view?.choices.length)).toEqual([2]);
    expect(questions.asked()).toEqual([]);
    expect(pokes()).toBe(0);
  });

  it('asks at 15:00 when Mittens depends, and Mittens waits until 15:15', async () => {
    const { questions, run, pokes } = setup();
    await run('14:59');
    expect(questions.asked()).toEqual([]);
    await run('15:00');
    expect(questions.waitsFor('ann', 'farm', at('15:00'))).toEqual(at('15:15'));
    expect(questions.asked().map((q) => q.row.asks)).toEqual([1]);
    expect(pokes()).toBe(1);
  });

  it('does not ask while nothing depends on the answer', async () => {
    const { questions, run } = setup();
    await run('15:00', [view([])]);
    expect(questions.asked()).toEqual([]);
  });

  it('does not wait with shiftEndWaitMin 0', async () => {
    const { questions, run } = setup({ waitMin: 0 });
    await run('15:00');
    expect(questions.asked()).toHaveLength(1);
    expect(questions.waitsFor('ann', 'farm', at('15:00'))).toBeNull();
  });

  it('Until 19:20 says she stays and closes the question for the day', async () => {
    const { questions, run, stays } = setup();
    await run('15:00');
    expect(await questions.answer('ann', 'farm', { kind: 'time', until: at('19:20') }, 'bot')).toBe(
      true,
    );
    expect(stays).toEqual([{ userId: 'ann', until: at('19:20'), via: 'bot' }]);
    expect(questions.closed('ann', 'farm', at('15:05'))).toBe(true);
    expect(questions.waitsFor('ann', 'farm', at('15:05'))).toBeNull();
    expect(questions.open('ann')).toEqual([]);
    expect(questions.asked()[0]?.row).toMatchObject({ answer: 'time', answeredVia: 'bot' });
  });

  it("Don't know yet ends the wait, and the chat asks again no sooner than an hour later", async () => {
    const { questions, run, pokes } = setup();
    await run('15:00');
    await questions.answer('ann', 'farm', { kind: 'unknown' }, 'bot');
    expect(questions.waitsFor('ann', 'farm', at('15:02'))).toBeNull();
    expect(questions.closed('ann', 'farm', at('15:02'))).toBe(false);
    expect(pokes()).toBe(2);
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

  it('records what was planned when the wait runs out with no answer', async () => {
    const { questions, run } = setup();
    await run('15:00');
    await run('15:10');
    expect(questions.asked()[0]?.row.outcome).toBeNull();
    await run('15:15', [view()], startsHandles, 'on');
    expect(questions.asked()[0]?.row.outcome).toEqual({
      at: at('15:15'),
      plannedFor: at('18:00'),
      started: true,
      printers: [
        {
          printerId: 'mittens',
          printerName: 'Mittens',
          plateName: 'Cat wand handle ×6',
          endsAt: at('17:40'),
        },
      ],
    });
  });

  it('answers false for a person with no question today', async () => {
    const { questions } = setup();
    expect(await questions.answer('bob', 'farm', { kind: 'unknown' }, 'web')).toBe(false);
  });

  it('keeps the questions across a restart', async () => {
    const first = setup();
    await first.run('15:00');
    const again = new ShiftEndQuestions({
      questions: first.repo,
      clock: first.clock,
      settings: { farm: async () => ({}), effective: async () => ({}) as never },
      stayUntil: async () => {},
      poke: () => {},
    });
    await again.start();
    expect(again.waitsFor('ann', 'farm', at('15:05'))).toEqual(at('15:15'));
  });
});
