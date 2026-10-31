import { describe, expect, it } from 'vitest';
import { KeyedLock } from './lock.ts';

/** A promise with its resolve handle, to hold a task open until the test lets it go. */
function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

describe('KeyedLock', () => {
  it('runs two tasks on the same key one after the other', async () => {
    const lock = new KeyedLock();
    const events: string[] = [];
    const first = gate();

    const a = lock.run('hash', async () => {
      events.push('a start');
      await first.promise;
      events.push('a end');
    });
    const b = lock.run('hash', async () => {
      events.push('b start');
      events.push('b end');
    });

    await new Promise((resolve) => setImmediate(resolve));
    expect(events).toEqual(['a start']);
    first.open();
    await Promise.all([a, b]);
    expect(events).toEqual(['a start', 'a end', 'b start', 'b end']);
  });

  it('lets tasks on different keys overlap', async () => {
    const lock = new KeyedLock();
    const events: string[] = [];
    const release = gate();

    const a = lock.run('one', async () => {
      events.push('a start');
      await release.promise;
      events.push('a end');
    });
    const b = lock.run('two', async () => {
      events.push('b start');
    });

    await b;
    expect(events).toEqual(['a start', 'b start']);
    release.open();
    await a;
  });

  it('returns what the task returns', async () => {
    expect(await new KeyedLock().run('k', async () => 42)).toBe(42);
  });

  it('releases the key when a task rejects', async () => {
    const lock = new KeyedLock();
    await expect(
      lock.run('k', async () => {
        throw new Error('hairball');
      }),
    ).rejects.toThrow('hairball');
    expect(await lock.run('k', async () => 'next')).toBe('next');
  });

  it('leaves no keys behind', async () => {
    const lock = new KeyedLock();
    await Promise.allSettled([
      lock.run('a', async () => 1),
      lock.run('a', async () => {
        throw new Error('no');
      }),
      lock.run('b', async () => 2),
    ]);
    expect(lock.size).toBe(0);
  });
});
