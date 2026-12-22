import { describe, expect, it } from 'vitest';
import { FakeClock } from '../clock.ts';
import { Conversations } from './conversation.ts';
import { QuestionLimits } from './limits.ts';

const START = new Date('2026-12-22T10:00:00Z');
const MIN = 60_000;
const LIMITS = { perPersonHour: 20, perFarmDay: 200 };

describe('QuestionLimits', () => {
  it('refuses the 21st question of an hour until the first is an hour old', () => {
    const clock = new FakeClock(START);
    const limits = new QuestionLimits(clock);
    for (let i = 0; i < 20; i++) {
      expect(limits.take('tom', LIMITS)).toEqual({ ok: true });
      clock.advance(MIN);
    }
    const retryAt = new Date('2026-12-22T11:00:00Z');
    expect(limits.take('tom', LIMITS)).toEqual({ ok: false, retryAt });
    expect(limits.take('kit', LIMITS)).toEqual({ ok: true });
    clock.advance(retryAt.getTime() - clock.now().getTime());
    expect(limits.take('tom', LIMITS)).toEqual({ ok: true });
    expect(limits.take('tom', LIMITS)).toMatchObject({ ok: false });
  });

  it('refuses everyone when the farm asked enough in 24 hours, and does not count a refusal', () => {
    const clock = new FakeClock(START);
    const limits = new QuestionLimits(clock);
    const few = { perPersonHour: 20, perFarmDay: 2 };
    limits.take('tom', few);
    clock.advance(MIN);
    limits.take('kit', few);
    for (let i = 0; i < 3; i++) {
      expect(limits.take('luna', few)).toEqual({
        ok: false,
        retryAt: new Date('2026-12-23T10:00:00Z'),
      });
    }
    clock.advance(24 * 60 * MIN - MIN);
    expect(limits.take('luna', few)).toEqual({ ok: true });
  });

  it('says whether there is room without counting', () => {
    const clock = new FakeClock(new Date('2026-12-22T10:00:00Z'));
    const limits = new QuestionLimits(clock);
    const one = { perPersonHour: 1, perFarmDay: 10 };
    expect(limits.room('socks', one)).toEqual({ ok: true });
    expect(limits.take('socks', one)).toEqual({ ok: true });
    expect(limits.room('socks', one)).toMatchObject({ ok: false });
  });

  it('holds a lowered limit at once', () => {
    const limits = new QuestionLimits(new FakeClock(START));
    limits.take('tom', LIMITS);
    limits.take('tom', LIMITS);
    expect(limits.take('tom', { perPersonHour: 1, perFarmDay: 200 })).toMatchObject({ ok: false });
  });
});

describe('Conversations', () => {
  const exchange = (question: string) => ({ question, answer: 'Yes.' });

  it('remembers the last three questions of its own key', () => {
    const conversations = new Conversations(new FakeClock(START));
    for (const question of ['a', 'b', 'c', 'd']) conversations.add('tom', exchange(question));
    expect(conversations.earlier('tom').map((e) => e.question)).toEqual(['b', 'c', 'd']);
    expect(conversations.earlier('kit')).toEqual([]);
  });

  it('forgets a conversation ten minutes after its latest question', () => {
    const clock = new FakeClock(START);
    const conversations = new Conversations(clock);
    conversations.add('tom', exchange('a'));
    clock.advance(9 * MIN);
    conversations.add('tom', exchange('b'));
    clock.advance(9 * MIN);
    expect(conversations.earlier('tom')).toHaveLength(2);
    clock.advance(MIN);
    expect(conversations.size).toBe(0);
  });
});
