import { FakeClock } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { CallPace } from './pace.ts';

const never = new AbortController().signal;
const turn = () => new Promise((resolve) => setImmediate(resolve));

/** Work that ends when the test says so. */
function held() {
  let end = () => {};
  const done = new Promise<void>((resolve) => {
    end = resolve;
  });
  let started = false;
  return {
    work: async () => {
      started = true;
      await done;
      return 'purr';
    },
    end: () => end(),
    started: () => started,
  };
}

describe('CallPace', () => {
  it('takes 60 calls a minute of a connection, and those of others apart', async () => {
    const clock = new FakeClock(new Date('2026-12-22T14:00:00Z'));
    const pace = new CallPace(clock);
    for (let i = 0; i < 60; i++) expect(await pace.run('luna', never, async () => i)).toBe(i);
    expect(await pace.run('luna', never, async () => 'more')).toBeNull();
    expect(await pace.run('tiger', never, async () => 'other')).toBe('other');
    clock.advance(60_000);
    expect(await pace.run('luna', never, async () => 'later')).toBe('later');
  });

  it('runs two at a time, and the third when one ends', async () => {
    const pace = new CallPace(new FakeClock(new Date('2026-12-22T14:00:00Z')));
    const calls = [held(), held(), held()];
    const answers = calls.map(({ work }) => pace.run('luna', never, work));
    await turn();
    expect(calls.map((call) => call.started())).toEqual([true, true, false]);
    calls[0]?.end();
    await answers[0];
    await turn();
    expect(calls[2]?.started()).toBe(true);
    for (const call of calls) call.end();
    expect(await Promise.all(answers)).toEqual(['purr', 'purr', 'purr']);
  });

  it('goes on after a call that failed, and forgets one that gave up waiting', async () => {
    const pace = new CallPace(new FakeClock(new Date('2026-12-22T14:00:00Z')), {
      perMinute: 60,
      atOnce: 1,
    });
    const first = held();
    const running = pace.run('luna', never, first.work);
    const gone = new AbortController();
    const second = held();
    const waiting = pace.run('luna', gone.signal, second.work);
    const failing = pace.run('luna', never, async () => {
      throw new Error('hairball');
    });
    gone.abort(new Error('gone'));
    await expect(waiting).rejects.toThrow('gone');
    first.end();
    await running;
    await expect(failing).rejects.toThrow('hairball');
    expect(second.started()).toBe(false);
    expect(await pace.run('luna', never, async () => 'on')).toBe('on');
  });
});
