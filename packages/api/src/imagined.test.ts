import { FakeClock, FakeScheduler, type Situation } from '@plastic-barrel/core';
import { playerFixtures as cats } from '@plastic-barrel/core/testing';
import { describe, expect, it } from 'vitest';
import { Imagined } from './imagined.ts';
import type { PlayerSnapshot } from './player-input.ts';

const snapshot = {} as PlayerSnapshot;
const situation = (key: string): Situation => ({
  key,
  schedulerId: 'night-owl',
  at: cats.at('21:00'),
  printerId: 'whiskers',
  queueIds: ['Night'],
  input: cats.input(cats.at('21:00'), [], []),
});
const answer = { kind: 'nothing' as const, sentence: 'Whiskers waits.' };

function imagined() {
  const clock = new FakeClock(cats.at('21:00'));
  const timers = new FakeScheduler(clock);
  return { imagined: new Imagined({ timers }), timers };
}

describe('imagined situations (rethink spec 11.6i)', () => {
  it('asks a batch, takes the answers and keeps them for the same situations', async () => {
    const { imagined: asks } = imagined();
    const batches: string[] = [];
    asks.onBatch((batch) => batches.push(batch.id));
    const asked = asks.ask('night-owl', [situation('a'), situation('b')], snapshot, 10_000);
    const [id] = batches;
    expect(asks.batch(id ?? '', 'night-owl')?.situations.map((one) => one.key)).toEqual(['a', 'b']);
    expect(asks.batch(id ?? '', 'another-owl')).toBeNull();
    expect(
      asks.answer(id ?? '', 'night-owl', [
        { key: 'a', ...answer },
        { key: 'b', ...answer },
      ]),
    ).toBe(2);
    expect([...(await asked).keys()]).toEqual(['a', 'b']);
    // The same situations again: answered from what is known, without a batch.
    expect([...(await asks.ask('night-owl', [situation('a')], snapshot, 10_000)).keys()]).toEqual([
      'a',
    ]);
    expect(batches).toHaveLength(1);
  });

  it('gives what came within the time and leaves the rest unanswered', async () => {
    const { imagined: asks, timers } = imagined();
    let id = '';
    asks.onBatch((batch) => {
      id = batch.id;
    });
    const asked = asks.ask('night-owl', [situation('a'), situation('b')], snapshot, 10_000);
    asks.answer(id, 'night-owl', [{ key: 'a', ...answer }]);
    await timers.advance(10_000);
    expect([...(await asked).keys()]).toEqual(['a']);
    // An answer to a batch that ended counts for nothing; the next forecast asks again.
    expect(asks.answer(id, 'night-owl', [{ key: 'b', ...answer }])).toBe(0);
  });
});
