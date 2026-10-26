import { describe, expect, it } from 'vitest';
import { type AdapterEvent, emptySnapshot, type PrinterAdapter } from './adapter.ts';
import { FakeClock } from './clock.ts';
import {
  FarmRuntime,
  type FarmStore,
  PlateInUseError,
  type StoredPrinter,
  type StoredRuntime,
} from './farm.ts';
import { createFarmHooks, type FarmNotification, type PrinterView } from './hooks.ts';
import type { JobState, PrinterSnapshot } from './printer.ts';
import { nextVisits } from './visit.ts';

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
  lastVisit: Date | null = null;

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
  async lastVisitAt(): Promise<Date | null> {
    return this.lastVisit;
  }
  async saveLastVisitAt(at: Date): Promise<void> {
    this.lastVisit = at;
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
    place: null,
    profileId: null,
    photo: null,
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

  it('announces a notification about the farm without a printer', async () => {
    const { store, hooks, farm } = await setup([]);
    const heard: FarmNotification[] = [];
    hooks.notification.tapPromise('test', async (notification) => {
      heard.push(notification);
    });
    const announced = await farm.announce('catalog_rate_limited', 'anonymous');
    expect(announced).toMatchObject({
      kind: 'catalog_rate_limited',
      printerId: null,
      printerName: '',
      reason: 'anonymous',
      createdAt: new Date('2026-10-26T01:00:00Z'),
    });
    expect(store.notifications).toEqual([announced]);
    expect(heard).toEqual([announced]);
  });

  it('says in a check notification why the printer needs a check', async () => {
    const { store, adapters, farm } = await setup([printer('a', { everConnected: true })]);
    adapters.get('a')?.push(online('printing'));
    adapters.get('a')?.push(online('error'));
    await farm.whenIdle();
    expect(store.notifications.map((n) => [n.kind, n.reason])).toEqual([
      ['needs_check', 'print_failed'],
      ['print_failed', null],
    ]);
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

  it('announces a printer once when it is gone from storage, not when it reconnects', async () => {
    const { store, hooks, farm } = await setup([printer('a'), printer('b')]);
    const removed: string[] = [];
    hooks.printerRemoved.tap('test', (printer) => {
      removed.push(printer.id);
    });
    await farm.reload('a');
    expect(removed).toEqual([]);
    store.printers = store.printers.filter((p) => p.id !== 'a');
    await farm.reload('a');
    await farm.reload('a');
    expect(removed).toEqual(['a']);
  });

  it('re-reads every printer without restarting adapters and publishes only changed ones', async () => {
    const rack = { id: 'rack', name: 'Cat tower', row: 0, column: 1 };
    const { store, adapters, hooks, farm } = await setup([
      printer('a', { place: rack }),
      printer('b'),
    ]);
    const before = adapters.get('a');
    const published: PrinterView[] = [];
    hooks.printerUpdated.tapPromise('test', async (view) => {
      published.push(view);
    });
    store.printers = [printer('a', { place: { ...rack, name: 'Scratching post' } }), printer('b')];
    await farm.refreshAll();
    expect(farm.view('a')?.place).toEqual({ ...rack, name: 'Scratching post' });
    expect(adapters.get('a')).toBe(before);
    expect(before?.stopped).toBe(false);
    expect(published.map((view) => view.id)).toEqual(['a']);

    // A model's new picture reaches the printers that show it, and only them.
    const picture = { id: 'f'.repeat(64), inherited: true };
    store.printers = [
      printer('a', { place: { ...rack, name: 'Scratching post' } }),
      printer('b', { profileId: 'mittens-0.4', photo: picture }),
    ];
    await farm.refreshAll();
    expect(farm.view('b')).toMatchObject({ profileId: 'mittens-0.4', photo: picture });
    expect(published.map((view) => view.id)).toEqual(['a', 'b']);
  });

  it('re-reads a renamed, retagged or moved printer without restarting its adapter', async () => {
    const rack = { id: 'rack', name: 'Cat tower', row: 0, column: 0 };
    const { store, adapters, hooks, farm } = await setup([printer('a', { place: rack })]);
    const before = adapters.get('a');
    before?.push(online());
    await farm.whenIdle();
    const published: PrinterView[] = [];
    hooks.printerUpdated.tapPromise('test', async (view) => {
      published.push(view);
    });
    store.printers = [
      printer('a', { name: 'Mittens', tags: ['small'], place: { ...rack, column: 1 } }),
    ];
    await farm.refresh('a');
    expect(adapters.get('a')).toBe(before);
    expect(before?.stopped).toBe(false);
    expect(farm.view('a')).toMatchObject({
      name: 'Mittens',
      tags: ['small'],
      place: { ...rack, column: 1 },
      snapshot: { klippy: 'ready' },
    });
    expect(published.map((view) => view.name)).toEqual(['Mittens']);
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

  it('records a confirmed check as the last visit to the farm', async () => {
    const { store, farm, clock } = await setup([
      printer('a', { everConnected: true, needsCheck: { reason: 'print_failed' } }),
      printer('b', { everConnected: true }),
    ]);
    expect(farm.lastVisitAt()).toBeNull();
    clock.advance(5 * 60_000);
    await farm.clearNeedsCheck(['b']);
    expect(farm.lastVisitAt()).toBeNull();
    await farm.clearNeedsCheck(['a']);
    expect(farm.lastVisitAt()).toEqual(new Date('2026-10-26T01:05:00Z'));
    expect(store.lastVisit).toEqual(new Date('2026-10-26T01:05:00Z'));
  });

  it('does not count a check confirmed on an out-of-service printer as a visit', async () => {
    const { store, farm, clock } = await setup([
      printer('a', {
        everConnected: true,
        mode: 'out_of_service',
        needsCheck: { reason: 'print_failed' },
      }),
      printer('b', { everConnected: true, needsCheck: { reason: 'print_failed' } }),
    ]);
    clock.advance(5 * 60_000);
    const [confirmed] = await farm.clearNeedsCheck(['a']);
    expect(confirmed?.needsCheck).toBeNull();
    expect(farm.lastVisitAt()).toBeNull();
    expect(store.lastVisit).toBeNull();

    // Together with a printer in service, it is a visit.
    await farm.clearNeedsCheck(['a', 'b']);
    expect(farm.lastVisitAt()).toEqual(new Date('2026-10-26T01:05:00Z'));
  });

  it('knows the last visit after a restart', async () => {
    const { farm } = await setup([], (s) => {
      s.lastVisit = new Date('2026-10-26T00:40:00Z');
    });
    expect(farm.lastVisitAt()).toEqual(new Date('2026-10-26T00:40:00Z'));
  });

  it('publishes the cleared printers after the last visit is known', async () => {
    const { farm, hooks } = await setup([
      printer('a', { everConnected: true, needsCheck: { reason: 'print_failed' } }),
    ]);
    const seen: Array<Date | null> = [];
    hooks.printerUpdated.tap('test', () => {
      seen.push(farm.lastVisitAt());
    });
    await farm.clearNeedsCheck(['a']);
    expect(seen).toEqual([new Date('2026-10-26T01:00:00Z')]);
  });
  describe('clearing plates', () => {
    /** A printer whose print has finished and whose plate waits to be cleared. */
    function finished(id: string, overrides: Partial<StoredPrinter> = {}): StoredPrinter {
      return printer(id, {
        everConnected: true,
        plateCleared: false,
        lastJobState: 'complete',
        lastKlippy: 'ready',
        ...overrides,
      });
    }

    it('clears the plate, saves it and keeps a check the printer also waits for', async () => {
      const { store, adapters, farm } = await setup([
        finished('a', { lastJobState: 'cancelled', needsCheck: { reason: 'print_cancelled' } }),
      ]);
      adapters.get('a')?.push(online('cancelled'));
      await farm.whenIdle();
      expect(farm.view('a')?.state).toBe('awaiting_clear');

      const [cleared] = await farm.clearPlates(['a']);
      expect(cleared?.state).toBe('idle');
      expect(cleared?.needsCheck).toEqual({ reason: 'print_cancelled' });
      expect(store.saved.get('a')).toMatchObject({
        plateCleared: true,
        needsCheck: { reason: 'print_cancelled' },
      });
    });

    it('refuses printers that are printing or paused and clears none of the plates', async () => {
      const { store, adapters, farm } = await setup([
        printer('a', { everConnected: true }),
        printer('b', { everConnected: true }),
        finished('c'),
      ]);
      adapters.get('a')?.push(online('printing'));
      adapters.get('b')?.push(online('printing'));
      adapters.get('b')?.push(online('paused'));
      adapters.get('c')?.push(online('complete'));
      await farm.whenIdle();
      store.saved.clear();

      const refused = farm.clearPlates(['a', 'b', 'c']);
      await expect(refused).rejects.toBeInstanceOf(PlateInUseError);
      await expect(refused).rejects.toMatchObject({
        printers: [
          { id: 'a', name: 'cat-a' },
          { id: 'b', name: 'cat-b' },
        ],
      });
      expect(farm.view('c')?.state).toBe('awaiting_clear');
      expect(store.saved.size).toBe(0);
      expect(farm.lastVisitAt()).toBeNull();
    });

    it('records a cleared plate as the last visit, before publishing the printer', async () => {
      const { store, adapters, farm, clock, hooks } = await setup([
        finished('a'),
        printer('b', { everConnected: true }),
      ]);
      adapters.get('a')?.push(online('complete'));
      adapters.get('b')?.push(online());
      await farm.whenIdle();
      clock.advance(5 * 60_000);

      // A plate that was already clear is no visit.
      await farm.clearPlates(['b']);
      expect(farm.lastVisitAt()).toBeNull();

      const seen: Array<Date | null> = [];
      hooks.printerUpdated.tap('test', () => {
        seen.push(farm.lastVisitAt());
      });
      await farm.clearPlates(['a']);
      const visit = new Date('2026-10-26T01:05:00Z');
      expect(farm.lastVisitAt()).toEqual(visit);
      expect(store.lastVisit).toEqual(visit);
      expect(seen).toEqual([visit]);
    });

    describe('the next visit after a plate is cleared in the evening', () => {
      const evening = (time: string) => new Date(`2026-10-26T${time}Z`);
      const waiting = ['mittens', 'socks', 'tiger', 'luna', 'nala'];
      const settings = { toleranceS: 30 * 60, intervalS: 15 * 60, idleAllowance: 0 };

      async function eveningFarm(oreo: Partial<StoredPrinter>) {
        const printing = ['ginger', 'pumpkin'];
        const farm = await setup(
          [
            finished('oreo', oreo),
            ...waiting.map((id) => finished(id)),
            ...printing.map((id) => printer(id, { everConnected: true })),
          ],
          (store) => {
            store.lastVisit = evening('19:40:00');
          },
        );
        const { adapters, clock } = farm;
        clock.set(evening('20:06:00'));
        adapters.get('oreo')?.push(online('complete'));
        const since = ['20:07:05', '20:07:20', '20:07:40', '20:08:05', '20:08:30'];
        for (const [i, id] of waiting.entries()) {
          clock.set(evening(since[i] as string));
          adapters.get(id)?.push(online('complete'));
          await farm.farm.whenIdle();
        }
        clock.set(evening('20:08:56'));
        for (const id of printing) {
          const snapshot = online('printing');
          // 225 s left: both finish at 20:12:41.
          adapters.get(id)?.push({
            ...snapshot,
            job: { ...snapshot.job, printDurationS: 600, estimatedTotalS: 825, progress: null },
          });
        }
        await farm.farm.whenIdle();
        await farm.farm.clearPlates(['oreo']);
        return farm;
      }

      it('can go at 20:12:41 with all seven, should go at 20:23:56', async () => {
        const { farm, clock } = await eveningFarm({});
        expect(farm.lastVisitAt()).toEqual(evening('20:08:56'));
        const plan = nextVisits(farm.views(), clock.now(), {
          ...settings,
          lastVisitAt: farm.lastVisitAt(),
        });
        expect(plan.next?.printers.map((entry) => entry.printer.id).sort()).toEqual(
          [...waiting, 'ginger', 'pumpkin'].sort(),
        );
        expect(plan.next?.canGoAt).toEqual(evening('20:12:41'));
        expect(plan.next?.shouldGoAt).toEqual(evening('20:23:56'));
      });

      it('keeps the last visit when the plate was on an out-of-service printer', async () => {
        const { farm, clock } = await eveningFarm({ mode: 'out_of_service' });
        expect(farm.lastVisitAt()).toEqual(evening('19:40:00'));
        const plan = nextVisits(farm.views(), clock.now(), {
          ...settings,
          lastVisitAt: farm.lastVisitAt(),
        });
        expect(plan.next?.printers).toHaveLength(7);
        expect(plan.next?.canGoAt).toEqual(evening('20:12:41'));
        expect(plan.next?.shouldGoAt).toEqual(evening('20:12:41'));
      });
    });

    it('does not count a plate cleared on an out-of-service printer as a visit', async () => {
      const { store, adapters, farm, clock } = await setup([
        finished('a', { mode: 'out_of_service' }),
        finished('b'),
      ]);
      adapters.get('a')?.push(online('complete'));
      adapters.get('b')?.push(online('complete'));
      await farm.whenIdle();
      clock.advance(5 * 60_000);

      const [cleared] = await farm.clearPlates(['a']);
      expect(cleared?.state).toBe('idle');
      expect(farm.lastVisitAt()).toBeNull();
      expect(store.lastVisit).toBeNull();

      await farm.clearPlates(['b']);
      expect(farm.lastVisitAt()).toEqual(new Date('2026-10-26T01:05:00Z'));
    });
  });
});
