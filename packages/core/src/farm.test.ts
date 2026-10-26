import { describe, expect, it } from 'vitest';
import { type AdapterEvent, emptySnapshot, type PrinterAdapter } from './adapter.ts';
import { FakeClock } from './clock.ts';
import { FarmRuntime, type FarmStore, type StoredPrinter, type StoredRuntime } from './farm.ts';
import { createFarmHooks, type FarmNotification, type PrinterView } from './hooks.ts';
import type { JobState, PrinterSnapshot } from './printer.ts';

class FakeAdapter implements PrinterAdapter {
  started = false;
  stopped = false;
  #listeners = new Set<(event: AdapterEvent) => void>();
  start(): void {
    this.started = true;
  }
  async stop(): Promise<void> {
    this.stopped = true;
  }
  subscribe(listener: (event: AdapterEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  push(snapshot: PrinterSnapshot): void {
    for (const listener of this.#listeners) listener({ type: 'snapshot', snapshot });
  }
}

class MemoryStore implements FarmStore {
  printers: StoredPrinter[] = [];
  saved = new Map<string, StoredRuntime>();
  notifications: FarmNotification[] = [];
  previousRunUnclean = false;
  stoppedCleanly = false;

  async listPrinters(): Promise<StoredPrinter[]> {
    return this.printers.map((printer) => ({ ...printer, ...(this.saved.get(printer.id) ?? {}) }));
  }
  async getSecret(): Promise<string | null> {
    return null;
  }
  async saveRuntime(id: string, runtime: StoredRuntime): Promise<void> {
    this.saved.set(id, runtime);
  }
  async markRunning(): Promise<boolean> {
    return this.previousRunUnclean;
  }
  async markStopped(): Promise<void> {
    this.stoppedCleanly = true;
  }
  async addNotification(notification: Omit<FarmNotification, 'id'>): Promise<FarmNotification> {
    const stored = { ...notification, id: `n${this.notifications.length + 1}` };
    this.notifications.push(stored);
    return stored;
  }
}

function printer(id: string, overrides: Partial<StoredPrinter> = {}): StoredPrinter {
  return {
    id,
    name: `cat-${id}`,
    adapter: 'moonraker',
    baseUrl: `http://${id}.local`,
    tags: [],
    grid: null,
    mode: 'auto',
    needsCheck: null,
    everConnected: false,
    plateCleared: true,
    lastJobState: null,
    lastKlippy: null,
    ...overrides,
  };
}

function online(job: JobState = 'standby'): PrinterSnapshot {
  const snapshot = emptySnapshot('online');
  return { ...snapshot, klippy: 'ready', job: { ...snapshot.job, state: job } };
}

async function setup(printers: StoredPrinter[], configure?: (store: MemoryStore) => void) {
  const store = new MemoryStore();
  store.printers = printers;
  configure?.(store);
  const adapters = new Map<string, FakeAdapter>();
  const hooks = createFarmHooks();
  const clock = new FakeClock(new Date('2026-10-26T01:00:00Z'));
  const farm = new FarmRuntime({
    store,
    hooks,
    clock,
    adapters: (stored) => {
      const adapter = new FakeAdapter();
      adapters.set(stored.id, adapter);
      return adapter;
    },
  });
  await farm.start();
  return { store, adapters, hooks, farm, clock };
}

describe('FarmRuntime', () => {
  it('starts an adapter per printer and persists the first-connection latch', async () => {
    const { store, adapters, farm } = await setup([printer('a')]);
    expect(adapters.get('a')?.started).toBe(true);
    adapters.get('a')?.push(online());
    await farm.whenIdle();
    expect(store.saved.get('a')).toMatchObject({
      needsCheck: { reason: 'first_connection' },
      everConnected: true,
    });
    expect(store.notifications.map((n) => n.kind)).toEqual(['needs_check']);
    expect(farm.view('a')?.needsCheck).toEqual({ reason: 'first_connection' });
  });

  it('latches every printer after an unclean shutdown', async () => {
    const { store, farm } = await setup(
      [printer('a', { everConnected: true }), printer('b', { everConnected: true })],
      (s) => {
        s.previousRunUnclean = true;
      },
    );
    expect(store.saved.get('a')?.needsCheck).toEqual({ reason: 'unclean_shutdown' });
    expect(farm.view('b')?.needsCheck).toEqual({ reason: 'unclean_shutdown' });
  });

  it('marks a clean stop and stops adapters', async () => {
    const { store, adapters, farm } = await setup([printer('a')]);
    await farm.stop();
    expect(store.stoppedCleanly).toBe(true);
    expect(adapters.get('a')?.stopped).toBe(true);
  });

  it('changes modes and clears checks in bulk', async () => {
    const { store, farm } = await setup([
      printer('a', { everConnected: true, needsCheck: { reason: 'print_failed' } }),
      printer('b', { everConnected: true, needsCheck: { reason: 'emergency_stop' } }),
    ]);
    await farm.setMode('a', 'out_of_service');
    await farm.clearNeedsCheck(['a', 'b']);
    expect(store.saved.get('b')?.needsCheck).toBeNull();
    const back = await farm.setMode('a', 'auto');
    expect(back.needsCheck).toEqual({ reason: 'left_out_of_service' });
    expect(store.saved.get('a')?.mode).toBe('auto');
  });

  it('notifies once when a print finishes', async () => {
    const { store, adapters, farm } = await setup([printer('a', { everConnected: true })]);
    const adapter = adapters.get('a');
    adapter?.push(online('printing'));
    adapter?.push(online('printing'));
    adapter?.push(online('complete'));
    adapter?.push(online('complete'));
    await farm.whenIdle();
    expect(store.notifications.map((n) => n.kind)).toEqual(['print_finished']);
    expect(farm.view('a')?.state).toBe('awaiting_clear');
  });

  it('reports printers going offline and back, but not the first connection', async () => {
    const { store, adapters, farm } = await setup([printer('a', { everConnected: true })]);
    const adapter = adapters.get('a');
    adapter?.push(online());
    adapter?.push(emptySnapshot('unreachable'));
    adapter?.push(online());
    await farm.whenIdle();
    expect(store.notifications.map((n) => n.kind)).toEqual(['printer_offline', 'printer_online']);
  });

  it('keeps processing when a hook listener throws', async () => {
    const { adapters, hooks, farm } = await setup([printer('a', { everConnected: true })]);
    const seen: PrinterView[] = [];
    hooks.printerUpdated.tapPromise('broken', async () => {
      throw new Error('boom');
    });
    hooks.printerUpdated.tapPromise('recorder', async (view) => {
      seen.push(view);
    });
    adapters.get('a')?.push(online());
    adapters.get('a')?.push(online('printing'));
    await farm.whenIdle();
    expect(seen.map((view) => view.snapshot.job.state)).toEqual(['standby', 'printing']);
  });

  it('starts and stops adapters on reload', async () => {
    const { store, adapters, farm } = await setup([printer('a')]);
    store.printers.push(printer('b'));
    await farm.reload('b');
    expect(adapters.get('b')?.started).toBe(true);
    store.printers = store.printers.filter((p) => p.id !== 'a');
    await farm.reload('a');
    expect(adapters.get('a')?.stopped).toBe(true);
    expect(farm.view('a')).toBeNull();
  });

  it('does not leak an adapter when one printer reloads twice at once', async () => {
    const store = new MemoryStore();
    const made: FakeAdapter[] = [];
    const farm = new FarmRuntime({
      store,
      hooks: createFarmHooks(),
      clock: new FakeClock(new Date('2026-10-26T01:00:00Z')),
      adapters: () => {
        const adapter = new FakeAdapter();
        made.push(adapter);
        return adapter;
      },
    });
    await farm.start();
    store.printers.push(printer('b'));
    await Promise.all([farm.reload('b'), farm.reload('b')]);
    expect(made.filter((adapter) => !adapter.stopped)).toHaveLength(1);
  });

  it('keeps a mode change made while the printer reloads', async () => {
    const { farm } = await setup([printer('a', { everConnected: true })]);
    await Promise.all([farm.reload('a'), farm.setMode('a', 'manual')]);
    expect(farm.view('a')?.mode).toBe('manual');
  });

  it('does not let a slow update save overwrite a newer snapshot', async () => {
    const { store, adapters, farm } = await setup([printer('a')]);
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const save = store.saveRuntime.bind(store);
    let calls = 0;
    store.saveRuntime = async (id, runtime) => {
      calls += 1;
      if (calls === 1) await gate;
      await save(id, runtime);
    };
    const update = farm.setMode('a', 'manual');
    await new Promise((resolve) => setTimeout(resolve, 0));
    adapters.get('a')?.push(online());
    await new Promise((resolve) => setTimeout(resolve, 0));
    release();
    await update;
    await farm.whenIdle();
    expect(store.saved.get('a')).toMatchObject({
      mode: 'manual',
      needsCheck: { reason: 'first_connection' },
    });
  });

  it('does not replay an old finished job after a restart', async () => {
    const { store, adapters, farm } = await setup([
      printer('a', {
        everConnected: true,
        lastJobState: 'complete',
        lastKlippy: 'ready',
        plateCleared: true,
      }),
    ]);
    adapters.get('a')?.push(online('complete'));
    await farm.whenIdle();
    expect(farm.view('a')?.state).toBe('idle');
    expect(store.notifications).toEqual([]);
  });

  it('remembers since when a printer waits and forgets it once it stops waiting', async () => {
    const { adapters, farm, clock } = await setup([printer('a', { everConnected: true })]);
    const adapter = adapters.get('a');
    adapter?.push(online('printing'));
    await farm.whenIdle();
    expect(farm.view('a')?.waitingSince).toBeNull();

    clock.advance(10 * 60_000);
    adapter?.push(online('complete'));
    await farm.whenIdle();
    const since = new Date('2026-10-26T01:10:00Z');
    expect(farm.view('a')?.state).toBe('awaiting_clear');
    expect(farm.view('a')?.waitingSince).toEqual(since);

    clock.advance(5 * 60_000);
    adapter?.push(online('complete'));
    await farm.whenIdle();
    expect(farm.view('a')?.waitingSince).toEqual(since);

    // A connection blip says nothing about the plate, so the wait goes on.
    adapter?.push(emptySnapshot('unreachable'));
    adapter?.push(online('complete'));
    await farm.whenIdle();
    expect(farm.view('a')?.waitingSince).toEqual(since);

    // Renaming or moving the printer reloads it; that does not restart the wait either.
    await farm.reload('a');
    adapters.get('a')?.push(online('complete'));
    await farm.whenIdle();
    expect(farm.view('a')?.waitingSince).toEqual(since);

    adapters.get('a')?.push(online('printing'));
    await farm.whenIdle();
    expect(farm.view('a')?.waitingSince).toBeNull();
  });

  it('starts the wait of a stored check at startup and ends it when the check is cleared', async () => {
    const { adapters, farm, clock } = await setup([
      printer('a', { everConnected: true, needsCheck: { reason: 'print_failed' } }),
    ]);
    expect(farm.view('a')?.waitingSince).toEqual(new Date('2026-10-26T01:00:00Z'));
    clock.advance(60_000);
    adapters.get('a')?.push(online());
    await farm.whenIdle();
    expect(farm.view('a')?.waitingSince).toEqual(new Date('2026-10-26T01:00:00Z'));
    const [cleared] = await farm.clearNeedsCheck(['a']);
    expect(cleared?.waitingSince).toBeNull();
  });

  it('gives the end of a print as a time by the clock, so a stale view does not look live', async () => {
    const { adapters, farm, clock } = await setup([printer('a', { everConnected: true })]);
    clock.advance(30 * 60_000);
    const snapshot = online('printing');
    adapters.get('a')?.push({
      ...snapshot,
      job: { ...snapshot.job, printDurationS: 600, estimatedTotalS: 1500, progress: null },
    });
    await farm.whenIdle();
    expect(farm.view('a')?.remainingS).toBe(900);
    expect(farm.view('a')?.endsAt).toEqual(new Date('2026-10-26T01:45:00Z'));

    adapters.get('a')?.push(online('complete'));
    await farm.whenIdle();
    expect(farm.view('a')?.endsAt).toBeNull();
  });
});
