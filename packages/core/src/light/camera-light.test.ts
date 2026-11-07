import { describe, expect, it } from 'vitest';
import { type CameraLightDeps, withCameraLight } from './camera-light.ts';
import type { Scheduler } from './runner.ts';

const request = { printerId: 'mittens', camera: 'Whisker cam', purpose: 'print_end_picture' };

/** Timers on a counter; `advance` fires them in order and lets promises settle between. */
class FakeScheduler implements Scheduler {
  #timers: Array<{ at: number; fn: () => void; id: number }> = [];
  #next = 0;
  #now = 0;

  after(ms: number, fn: () => void): () => void {
    const id = ++this.#next;
    this.#timers.push({ at: this.#now + ms, fn, id });
    return () => {
      this.#timers = this.#timers.filter((timer) => timer.id !== id);
    };
  }

  get pending(): number {
    return this.#timers.length;
  }

  async advance(ms: number): Promise<void> {
    const until = this.#now + ms;
    await settle();
    for (;;) {
      this.#timers.sort((a, b) => a.at - b.at || a.id - b.id);
      const due = this.#timers[0];
      if (due === undefined || due.at > until) break;
      this.#timers.shift();
      this.#now = Math.max(due.at, this.#now);
      due.fn();
      await settle();
    }
    this.#now = until;
    await settle();
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

/** A promise settled from outside, to hold an action or a wait open. */
function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type Lease = { leaseId: string; lightIds: string[]; active: boolean } | null;

/** Hand-written deps that record what happened, in order. */
class FakeDeps implements CameraLightDeps {
  readonly schedule = new FakeScheduler();
  readonly calls: string[] = [];
  readonly opened: Array<{ printerId: string; camera: string; purpose: string }> = [];
  readonly waited: string[][] = [];
  lease: Lease = { leaseId: 'lease-1', lightIds: ['mittens:Head'], active: true };
  openError: Error | null = null;
  failed: string[] = [];
  waitReadyResult: Promise<{ failed: string[] }> | null = null;
  delays: Record<string, number> = { 'mittens:Head': 2 };

  async openSystemLease(req: {
    printerId: string;
    camera: string;
    purpose: string;
  }): Promise<Lease> {
    this.opened.push(req);
    this.calls.push('open');
    if (this.openError !== null) throw this.openError;
    return this.lease;
  }

  renew(leaseId: string): void {
    this.calls.push(`renew ${leaseId}`);
  }

  release(leaseId: string): void {
    this.calls.push(`release ${leaseId}`);
  }

  async waitReady(lightIds: string[], signal?: AbortSignal): Promise<{ failed: string[] }> {
    this.waited.push(lightIds);
    this.calls.push('wait');
    const result = this.waitReadyResult ?? Promise.resolve({ failed: this.failed });
    return new Promise((resolve, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      result.then(resolve, reject);
    });
  }

  onDelayS(lightId: string): number {
    return this.delays[lightId] ?? 0;
  }
}

describe('withCameraLight', () => {
  it('a camera nothing lights runs the action at once', async () => {
    const deps = new FakeDeps();
    deps.lease = null;
    const outcome = await withCameraLight(deps, request, async () => {
      deps.calls.push('action');
      return 'picture';
    });
    expect(outcome).toEqual({ result: 'picture', lightFailed: false });
    expect(deps.calls).toEqual(['open', 'action']);
    expect(deps.opened).toEqual([request]);
  });

  it('auto off at the printer runs the action at once and releases the lease', async () => {
    const deps = new FakeDeps();
    deps.lease = { leaseId: 'lease-1', lightIds: ['mittens:Head'], active: false };
    const outcome = await withCameraLight(deps, request, async () => {
      deps.calls.push('action');
      return 'picture';
    });
    expect(outcome).toEqual({ result: 'picture', lightFailed: false });
    expect(deps.calls).toEqual(['open', 'release lease-1', 'action']);
    expect(deps.waited).toEqual([]);
  });

  it('waits for the lights before the action and passes the lights it waited for', async () => {
    const deps = new FakeDeps();
    deps.lease = { leaseId: 'lease-1', lightIds: ['mittens:Head', 'mittens:Bed'], active: true };
    const outcome = await withCameraLight(deps, request, async () => {
      deps.calls.push('action');
      return 'picture';
    });
    expect(outcome).toEqual({ result: 'picture', lightFailed: false });
    expect(deps.waited).toEqual([['mittens:Head', 'mittens:Bed']]);
    expect(deps.calls).toEqual(['open', 'wait', 'action', 'release lease-1']);
    expect(deps.schedule.pending).toBe(0);
  });

  it('renews the lease every 15 s while a long action runs', async () => {
    const deps = new FakeDeps();
    const hold = deferred<string>();
    const running = withCameraLight(deps, request, () => hold.promise);
    await deps.schedule.advance(14_999);
    expect(deps.calls.filter((call) => call.startsWith('renew'))).toEqual([]);
    await deps.schedule.advance(1);
    expect(deps.calls.filter((call) => call.startsWith('renew'))).toEqual(['renew lease-1']);
    await deps.schedule.advance(30_000);
    expect(deps.calls.filter((call) => call.startsWith('renew'))).toHaveLength(3);
    hold.resolve('picture');
    expect(await running).toEqual({ result: 'picture', lightFailed: false });
    expect(deps.calls.at(-1)).toBe('release lease-1');
    expect(deps.schedule.pending).toBe(0);
    await deps.schedule.advance(60_000);
    expect(deps.calls.filter((call) => call.startsWith('renew'))).toHaveLength(3);
  });

  it('a failing light still runs the action and says lightFailed', async () => {
    const deps = new FakeDeps();
    deps.failed = ['mittens:Head'];
    const outcome = await withCameraLight(deps, request, async () => {
      deps.calls.push('action');
      return 'dark picture';
    });
    expect(outcome).toEqual({ result: 'dark picture', lightFailed: true });
    expect(deps.calls).toEqual(['open', 'wait', 'action', 'release lease-1']);
  });

  it('the lease is released when the action throws', async () => {
    const deps = new FakeDeps();
    await expect(
      withCameraLight(deps, request, async () => {
        throw new Error('Whisker cam is not answering');
      }),
    ).rejects.toThrow('Whisker cam is not answering');
    expect(deps.calls).toEqual(['open', 'wait', 'release lease-1']);
    expect(deps.schedule.pending).toBe(0);
  });

  it('the lease is released when waitReady rejects', async () => {
    const deps = new FakeDeps();
    const wait = deferred<{ failed: string[] }>();
    deps.waitReadyResult = wait.promise;
    const running = withCameraLight(deps, request, async () => {
      deps.calls.push('action');
      return 'dark picture';
    });
    wait.reject(new Error('Mittens went away'));
    expect(await running).toEqual({ result: 'dark picture', lightFailed: true });
    expect(deps.calls).toEqual(['open', 'wait', 'action', 'release lease-1']);
    expect(deps.schedule.pending).toBe(0);
  });

  it('a wait that never ends is cut off at the limit, the action runs and lightFailed is true', async () => {
    const deps = new FakeDeps();
    deps.waitReadyResult = deferred<{ failed: string[] }>().promise;
    let ran = 0;
    const running = withCameraLight(deps, request, async () => {
      ran += 1;
      return 'dark picture';
    });
    await deps.schedule.advance(31_999);
    expect(ran).toBe(0);
    await deps.schedule.advance(1);
    expect(ran).toBe(1);
    expect(await running).toEqual({ result: 'dark picture', lightFailed: true });
  });

  it('the limit is the longest turn-on delay plus the allowance', async () => {
    const deps = new FakeDeps();
    deps.lease = { leaseId: 'lease-1', lightIds: ['mittens:Head', 'mittens:Bed'], active: true };
    deps.delays = { 'mittens:Head': 2, 'mittens:Bed': 60 };
    deps.waitReadyResult = deferred<{ failed: string[] }>().promise;
    let ran = false;
    const running = withCameraLight(deps, request, async () => {
      ran = true;
      return 'dark picture';
    });
    await deps.schedule.advance(89_999);
    expect(ran).toBe(false);
    await deps.schedule.advance(1);
    expect(ran).toBe(true);
    await running;
  });

  it('the lease is renewed and then released after the timeout', async () => {
    const deps = new FakeDeps();
    deps.waitReadyResult = deferred<{ failed: string[] }>().promise;
    const hold = deferred<string>();
    const running = withCameraLight(deps, request, () => hold.promise);
    await deps.schedule.advance(32_000);
    await deps.schedule.advance(13_000);
    expect(deps.calls.filter((call) => call.startsWith('renew'))).toHaveLength(3);
    expect(deps.calls).not.toContain('release lease-1');
    hold.resolve('dark picture');
    await running;
    expect(deps.calls.at(-1)).toBe('release lease-1');
  });

  it('no timer is left behind', async () => {
    const deps = new FakeDeps();
    deps.waitReadyResult = deferred<{ failed: string[] }>().promise;
    const running = withCameraLight(deps, request, async () => 'dark picture');
    await deps.schedule.advance(32_000);
    await running;
    expect(deps.schedule.pending).toBe(0);
  });

  it('a wait that ends before the limit cancels the timer', async () => {
    const deps = new FakeDeps();
    const hold = deferred<string>();
    const running = withCameraLight(deps, request, () => hold.promise);
    await deps.schedule.advance(0);
    expect(deps.schedule.pending).toBe(1);
    hold.resolve('picture');
    expect(await running).toEqual({ result: 'picture', lightFailed: false });
  });

  it('opening the lease failing still runs the action with lightFailed', async () => {
    const deps = new FakeDeps();
    deps.openError = new Error('the light service is down');
    const outcome = await withCameraLight(deps, request, async () => {
      deps.calls.push('action');
      return 'dark picture';
    });
    expect(outcome).toEqual({ result: 'dark picture', lightFailed: true });
    expect(deps.calls).toEqual(['open', 'action']);
  });
});
