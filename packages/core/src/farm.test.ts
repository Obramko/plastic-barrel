import { describe, expect, it, vi } from 'vitest';
import { type AdapterEvent, emptySnapshot, type PrinterAdapter } from './adapter.ts';
import type { Camera } from './camera.ts';
import { FakeClock } from './clock.ts';
import {
  FarmRuntime,
  type FarmStore,
  type HoldChanges,
  PlateInUseError,
  type StoredPrinter,
  type StoredRuntime,
} from './farm.ts';
import { type OpenWarning, type PrinterWarning, WARNING_QUIET_S } from './health.ts';
import { type ClearingHold, HoldRuleError } from './hold.ts';
import { createFarmHooks, type FarmNotification, type PrinterView } from './hooks.ts';
import { emptyHostInfo, type HostInfo, type PrinterFile, PrinterFileError } from './host.ts';
import type { OnMyWay, OnMyWayEnd } from './on-my-way.ts';
import type { JobState, PrinterSnapshot } from './printer.ts';
import { NO_OVERRIDES } from './settings.ts';
import { nextVisits } from './visit.ts';

class FakeAdapter implements PrinterAdapter {
  started = false;
  stopped = false;
  host: HostInfo = { ...emptyHostInfo(), hostname: 'mittens' };
  files = new Map<string, string>([['printer.cfg', '[printer]\n']]);
  hostInfo(): HostInfo {
    return this.host;
  }
  async configFiles(): Promise<PrinterFile[]> {
    return [...this.files].map(([path, content]) => ({
      path,
      sizeBytes: content.length,
      modifiedAt: new Date('2026-10-25T12:00:00Z'),
    }));
  }
  async readConfigFile(path: string, maxBytes: number): Promise<string> {
    const content = this.files.get(path);
    if (content === undefined) throw new PrinterFileError('not_found', path);
    if (content.length > maxBytes) throw new PrinterFileError('too_large', path);
    return content;
  }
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
    this.emit({ type: 'snapshot', snapshot });
  }
  emit(event: AdapterEvent): void {
    for (const listener of this.#listeners) listener(event);
  }
}

class MemoryStore implements FarmStore {
  printers: StoredPrinter[] = [];
  saved = new Map<string, StoredRuntime>();
  notifications: FarmNotification[] = [];
  previousRunUnclean = false;
  stoppedCleanly = false;
  lastVisit: Date | null = null;
  holds: Array<ClearingHold & { endedAt: Date | null; endedBy: string | null }> = [];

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
  async openHold(): Promise<ClearingHold | null> {
    const open = this.holds.find((hold) => hold.endedAt === null);
    return open === undefined ? null : holdOf(open);
  }
  async startHold(hold: Omit<ClearingHold, 'id'>): Promise<ClearingHold> {
    const stored = { ...hold, id: `h${this.holds.length + 1}`, endedAt: null, endedBy: null };
    this.holds.push(stored);
    return holdOf(stored);
  }
  async changeHold(id: string, changes: HoldChanges): Promise<ClearingHold> {
    const stored = this.holds.find((hold) => hold.id === id);
    if (stored === undefined) throw new Error(`Unknown hold ${id}`);
    Object.assign(stored, changes);
    return holdOf(stored);
  }
  async endHold(id: string, ended: { endedAt: Date; endedBy: string | null }): Promise<void> {
    const stored = this.holds.find((hold) => hold.id === id);
    if (stored !== undefined) Object.assign(stored, ended);
  }
  ways: Array<
    OnMyWay & { endedAt: Date | null; endReason: OnMyWayEnd | null; remindsAgain: boolean }
  > = [];
  async openOnMyWay(): Promise<OnMyWay | null> {
    const open = this.ways.find((way) => way.endedAt === null);
    return open === undefined ? null : wayOf(open);
  }
  async lastMissedOnMyWayAt(): Promise<Date | null> {
    const missed = this.ways.flatMap((way) =>
      way.endedAt !== null && way.remindsAgain ? [way.endedAt.getTime()] : [],
    );
    return missed.length === 0 ? null : new Date(Math.max(...missed));
  }
  async startOnMyWay(way: Omit<OnMyWay, 'id'>): Promise<OnMyWay> {
    const stored = {
      ...way,
      id: `w${this.ways.length + 1}`,
      endedAt: null,
      endReason: null,
      remindsAgain: false,
    };
    this.ways.push(stored);
    return wayOf(stored);
  }
  async endOnMyWay(
    id: string,
    ended: { endedAt: Date; reason: OnMyWayEnd; remindsAgain: boolean },
  ): Promise<void> {
    const stored = this.ways.find((way) => way.id === id && way.endedAt === null);
    if (stored !== undefined) {
      Object.assign(stored, {
        endedAt: ended.endedAt,
        endReason: ended.reason,
        remindsAgain: ended.remindsAgain,
      });
    }
  }
  async addNotification(notification: Omit<FarmNotification, 'id'>): Promise<FarmNotification> {
    const stored = { ...notification, id: `n${this.notifications.length + 1}` };
    this.notifications.push(stored);
    return stored;
  }
  log: Array<OpenWarning & { printerId: string; clearedAt: Date | null }> = [];
  async openWarnings(): Promise<Array<OpenWarning & { printerId: string }>> {
    return this.log.filter((entry) => entry.clearedAt === null);
  }
  async addWarning(printerId: string, warning: PrinterWarning, raisedAt: Date): Promise<string> {
    const id = `w${this.log.length + 1}`;
    this.log.push({ ...warning, id, printerId, raisedAt, clearedAt: null });
    return id;
  }
  async clearWarning(id: string, clearedAt: Date): Promise<void> {
    const entry = this.log.find((candidate) => candidate.id === id);
    if (entry !== undefined) entry.clearedAt = clearedAt;
  }
}

function holdOf(stored: ClearingHold): ClearingHold {
  return {
    id: stored.id,
    note: stored.note,
    setById: stored.setById,
    setBy: stored.setBy,
    startedAt: stored.startedAt,
    endsAt: stored.endsAt,
  };
}

function wayOf(stored: OnMyWay): OnMyWay {
  return {
    id: stored.id,
    userId: stored.userId,
    username: stored.username,
    since: stored.since,
    until: stored.until,
  };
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
    hiddenTemperatureSeries: [],
    hiddenCameras: [],
    mode: 'auto',
    needsCheck: null,
    everConnected: false,
    plateCleared: true,
    lastJobState: null,
    lastKlippy: null,
    finishedAt: null,
    overrides: NO_OVERRIDES,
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

  describe('with an offline notification delay', () => {
    it('reports a printer offline only once it stays unreachable for the delay', async () => {
      const { store, adapters, farm, clock } = await setup([printer('a', { everConnected: true })]);
      await farm.setFarmSettings({ coolingMin: 0, offlineNotifyMin: 5 });
      const adapter = adapters.get('a');
      adapter?.push(online());
      adapter?.push(emptySnapshot('unreachable'));
      await farm.whenIdle();
      clock.advance(299_000);
      await farm.notifyOffline();
      expect(store.notifications).toEqual([]);
      clock.advance(1_000);
      await farm.notifyOffline();
      await farm.notifyOffline();
      expect(store.notifications.map((n) => n.kind)).toEqual(['printer_offline']);
      adapter?.push(online());
      await farm.whenIdle();
      expect(store.notifications.map((n) => n.kind)).toEqual(['printer_offline', 'printer_online']);
    });

    it('says nothing about a printer that comes back within the delay', async () => {
      const { store, adapters, farm, clock } = await setup([printer('a', { everConnected: true })]);
      await farm.setFarmSettings({ coolingMin: 0, offlineNotifyMin: 5 });
      const adapter = adapters.get('a');
      adapter?.push(online());
      adapter?.push(emptySnapshot('unreachable'));
      await farm.whenIdle();
      clock.advance(200_000);
      adapter?.push(online());
      await farm.whenIdle();
      clock.advance(200_000);
      await farm.notifyOffline();
      expect(store.notifications).toEqual([]);
    });

    it('waits for the printer’s own delay, or its model’s, over the farm’s', async () => {
      const { store, adapters, farm, clock } = await setup([
        printer('a', {
          everConnected: true,
          overrides: { model: {}, printer: { offlineNotifyMin: 1 } },
        }),
        printer('b', {
          everConnected: true,
          overrides: { model: { offlineNotifyMin: 2 }, printer: {} },
        }),
        printer('c', { everConnected: true }),
      ]);
      await farm.setFarmSettings({ coolingMin: 0, offlineNotifyMin: 5 });
      for (const id of ['a', 'b', 'c']) {
        adapters.get(id)?.push(online());
        adapters.get(id)?.push(emptySnapshot('unreachable'));
      }
      await farm.whenIdle();
      const offline = () =>
        store.notifications.filter((n) => n.kind === 'printer_offline').map((n) => n.printerId);
      clock.advance(60_000);
      await farm.notifyOffline();
      expect(offline()).toEqual(['a']);
      clock.advance(60_000);
      await farm.notifyOffline();
      expect(offline()).toEqual(['a', 'b']);
      clock.advance(180_000);
      await farm.notifyOffline();
      expect(offline()).toEqual(['a', 'b', 'c']);
    });

    it('counts the delay from the first unreachable snapshot', async () => {
      const { store, adapters, farm, clock } = await setup([printer('a', { everConnected: true })]);
      await farm.setFarmSettings({ coolingMin: 0, offlineNotifyMin: 5 });
      const adapter = adapters.get('a');
      adapter?.push(online());
      adapter?.push(emptySnapshot('unreachable'));
      await farm.whenIdle();
      clock.advance(300_000);
      adapter?.push(emptySnapshot('unreachable'));
      await farm.whenIdle();
      expect(store.notifications.map((n) => n.kind)).toEqual(['printer_offline']);
    });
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

  it('shows the cameras the printer reports and publishes only a change', async () => {
    const { adapters, hooks, farm } = await setup([printer('a')]);
    expect(farm.view('a')?.cameras).toEqual([]);
    const published: PrinterView[] = [];
    hooks.printerUpdated.tapPromise('test', async (view) => {
      published.push(view);
    });
    const cameras: Camera[] = [
      {
        name: 'Whisker cam',
        enabled: true,
        service: 'mjpegstreamer',
        streamFormat: 'mjpeg',
        streamUrl: 'http://a.local/webcam/?action=stream',
        snapshotUrl: 'http://a.local/webcam/?action=snapshot',
        rotation: 90,
        flipHorizontal: true,
        flipVertical: false,
        aspectRatio: 16 / 9,
      },
    ];
    adapters.get('a')?.emit({ type: 'cameras', cameras });
    await farm.whenIdle();
    expect(farm.view('a')?.cameras).toEqual(cameras);
    adapters.get('a')?.emit({ type: 'cameras', cameras: structuredClone(cameras) });
    await farm.whenIdle();
    expect(published).toHaveLength(1);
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

  it('remembers when the last print ended, until the next one ends', async () => {
    const { store, adapters, farm, clock } = await setup([printer('a', { everConnected: true })]);
    const adapter = adapters.get('a');
    adapter?.push(online('printing'));
    await farm.whenIdle();
    expect(store.saved.get('a')?.finishedAt).toBeNull();

    clock.advance(10 * 60_000);
    adapter?.push(online('complete'));
    await farm.whenIdle();
    expect(store.saved.get('a')?.finishedAt).toEqual(new Date('2026-10-26T01:10:00Z'));

    clock.advance(5 * 60_000);
    adapter?.push(online('complete'));
    await farm.clearPlates(['a']);
    adapter?.push(online('printing'));
    await farm.whenIdle();
    expect(store.saved.get('a')?.finishedAt).toEqual(new Date('2026-10-26T01:10:00Z'));

    // A print that disappears mid-way ends too: its plate holds what was printed so far.
    clock.advance(5 * 60_000);
    adapter?.push(online('standby'));
    await farm.whenIdle();
    expect(store.saved.get('a')?.finishedAt).toEqual(new Date('2026-10-26T01:20:00Z'));
  });

  describe('cooling before clearing', () => {
    const at = (time: string) => new Date(`2026-10-26T${time}Z`);

    it('cools a finished plate, and still records it cleared while it cools', async () => {
      const { adapters, farm, clock } = await setup([printer('a', { everConnected: true })]);
      expect(farm.view('a')?.coolingS).toBe(0);
      await farm.setFarmSettings({ coolingMin: 15, offlineNotifyMin: 0 });
      const adapter = adapters.get('a');
      adapter?.push(online('printing'));
      await farm.whenIdle();
      expect(farm.view('a')?.coolingUntil).toBeNull();

      clock.advance(10 * 60_000);
      adapter?.push(online('complete'));
      await farm.whenIdle();
      expect(farm.view('a')).toMatchObject({
        state: 'awaiting_clear',
        waitingSince: at('01:10:00'),
        coolingUntil: at('01:25:00'),
      });

      clock.advance(5 * 60_000);
      const [cleared] = await farm.clearPlates(['a']);
      expect(cleared).toMatchObject({ state: 'idle', coolingUntil: null });
      expect(farm.lastVisitAt()).toEqual(at('01:15:00'));
    });

    it('does not make a check wait, and cools for what is left once it is confirmed', async () => {
      const { adapters, farm, clock } = await setup([printer('a', { everConnected: true })]);
      await farm.setFarmSettings({ coolingMin: 15, offlineNotifyMin: 0 });
      adapters.get('a')?.push(online('printing'));
      adapters.get('a')?.push(online('cancelled'));
      await farm.whenIdle();
      expect(farm.view('a')?.needsCheck).toEqual({ reason: 'print_cancelled' });
      expect(farm.view('a')?.coolingUntil).toBeNull();

      clock.advance(5 * 60_000);
      const [checked] = await farm.clearNeedsCheck(['a']);
      expect(checked?.coolingUntil).toEqual(at('01:15:00'));
    });

    it('keeps cooling from the stored end of the print after a restart', async () => {
      const { adapters, farm } = await setup([
        printer('a', {
          everConnected: true,
          plateCleared: false,
          lastJobState: 'complete',
          lastKlippy: 'ready',
          finishedAt: at('00:50:00'),
        }),
        printer('b', {
          everConnected: true,
          plateCleared: false,
          lastJobState: 'complete',
          lastKlippy: 'ready',
        }),
      ]);
      await farm.setFarmSettings({ coolingMin: 15, offlineNotifyMin: 0 });
      adapters.get('a')?.push(online('complete'));
      adapters.get('b')?.push(online('complete'));
      await farm.whenIdle();
      expect(farm.view('a')?.coolingUntil).toEqual(at('01:05:00'));
      // Nobody knows when this one ended, so it counts as cooled.
      expect(farm.view('b')?.coolingUntil).toBeNull();
    });

    it('republishes every printer when the cooling time changes', async () => {
      const { adapters, hooks, farm } = await setup([
        printer('a', { everConnected: true }),
        printer('b', { everConnected: true }),
      ]);
      adapters.get('a')?.push(online());
      adapters.get('b')?.push(online());
      await farm.whenIdle();
      const published: string[] = [];
      hooks.printerUpdated.tap('test', (view) => {
        published.push(view.id);
      });
      await farm.setFarmSettings({ coolingMin: 0, offlineNotifyMin: 0 });
      expect(published).toEqual([]);
      await farm.setFarmSettings({ coolingMin: 10, offlineNotifyMin: 0 });
      expect(published.sort()).toEqual(['a', 'b']);
      expect(farm.view('a')?.coolingS).toBe(600);
    });

    it('cools for the model’s time over the farm’s, and the printer’s own over both', async () => {
      const finished = { everConnected: true, plateCleared: false, finishedAt: at('00:50:00') };
      const { adapters, farm } = await setup([
        printer('a', { ...finished, overrides: { model: { coolingMin: 30 }, printer: {} } }),
        printer('b', {
          ...finished,
          overrides: { model: { coolingMin: 30 }, printer: { coolingMin: 0 } },
        }),
        printer('c', finished),
      ]);
      await farm.setFarmSettings({ coolingMin: 15, offlineNotifyMin: 0 });
      for (const id of ['a', 'b', 'c']) adapters.get(id)?.push(online('complete'));
      await farm.whenIdle();
      expect(farm.view('a')).toMatchObject({ coolingS: 1800, coolingUntil: at('01:20:00') });
      expect(farm.view('b')).toMatchObject({ coolingS: 0, coolingUntil: null });
      expect(farm.view('c')).toMatchObject({ coolingS: 900, coolingUntil: at('01:05:00') });
    });

    it('plans a running print with its own cooling time', async () => {
      const { adapters, farm } = await setup([
        printer('a', {
          everConnected: true,
          overrides: { model: { coolingMin: 30 }, printer: {} },
        }),
      ]);
      await farm.setFarmSettings({ coolingMin: 15, offlineNotifyMin: 0 });
      const snapshot = online('printing');
      adapters.get('a')?.push({
        ...snapshot,
        job: { ...snapshot.job, progress: 0.5, printDurationS: 600 },
      });
      await farm.whenIdle();
      const view = farm.view('a');
      if (view === null) throw new Error('no view');
      const endsAt = at('01:00:00').getTime() + (view.remainingS ?? Number.NaN) * 1000;
      const plan = nextVisits([view], at('01:00:00'), {
        toleranceS: 0,
        intervalS: 0,
        lastVisitAt: null,
      });
      expect(plan.next?.canGoAt).toEqual(new Date(endsAt + 30 * 60_000));
    });

    it('republishes a printer whose override changed when it is refreshed', async () => {
      const { adapters, hooks, farm, store } = await setup([printer('a', { everConnected: true })]);
      adapters.get('a')?.push(online());
      await farm.whenIdle();
      const published: number[] = [];
      hooks.printerUpdated.tap('test', (view) => {
        published.push(view.coolingS);
      });
      store.printers = [
        printer('a', { everConnected: true, overrides: { model: {}, printer: { coolingMin: 5 } } }),
      ];
      await farm.refresh('a');
      await farm.refresh('a');
      expect(published).toEqual([300]);
    });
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
  describe('temperature history', () => {
    function warm(bed: number): PrinterSnapshot {
      return {
        ...online(),
        heaters: [
          { id: 'heater_bed', kind: 'bed', temperature: bed, target: 60, power: 1, maxPower: 1 },
        ],
      };
    }

    it('records readings of a ready printer and leaves a gap while it is offline', async () => {
      const { adapters, farm, clock } = await setup([printer('a', { everConnected: true })]);
      const adapter = adapters.get('a');
      adapter?.push(warm(30));
      await farm.whenIdle();
      clock.advance(10_000);
      adapter?.push(warm(40));
      await farm.whenIdle();
      clock.advance(5_000);
      adapter?.push(emptySnapshot('unreachable'));
      await farm.whenIdle();
      clock.advance(10_000);
      const history = farm.temperatures('a', 3600);
      expect(history?.from).toEqual(new Date('2026-10-26T01:00:00Z'));
      expect(history?.series[0]?.temperatures).toEqual([30, 30, 40, null, null, null]);
      expect(farm.temperatures('unknown', 3600)).toBeNull();
    });

    it('leaves the time Klipper was down empty after a restart backfills', async () => {
      const { adapters, farm, clock } = await setup([printer('a', { everConnected: true })]);
      const adapter = adapters.get('a');
      adapter?.push(warm(250));
      await farm.whenIdle();
      clock.advance(60_000);
      const down: PrinterSnapshot = {
        ...online(),
        klippy: 'shutdown',
        stateMessage: 'Heater heater_bed not heating at expected rate',
      };
      // The adapter polls while Klipper is down, about every two seconds.
      for (let i = 0; i < 90; i++) {
        adapter?.push(down);
        await farm.whenIdle();
        clock.advance(2_000);
      }
      adapter?.push(warm(40));
      const temperatures = Array.from({ length: 241 }, (_, i) => (i < 240 ? 250 : 40));
      adapter?.emit({
        type: 'temperature_history',
        intervalS: 1,
        series: [{ id: 'heater_bed', kind: 'bed', temperatures, targets: null, powers: null }],
      });
      await farm.whenIdle();
      const values = farm.temperatures('a', 3600)?.series[0]?.temperatures ?? [];
      expect(values.slice(0, 12)).toEqual(Array.from({ length: 12 }, () => 250));
      expect(values.slice(12, 48)).toEqual(Array.from({ length: 36 }, () => null));
      expect(values.at(-1)).toBe(40);
    });

    it('fills the time before the connection from the history the printer kept', async () => {
      const { adapters, farm, clock } = await setup([printer('a', { everConnected: true })]);
      clock.advance(10_000);
      adapters.get('a')?.emit({
        type: 'temperature_history',
        intervalS: 5,
        series: [
          {
            id: 'heater_bed',
            kind: 'bed',
            temperatures: [20, 25, 28],
            targets: [60, 60, 60],
            powers: [1, 1, 1],
          },
        ],
      });
      adapters.get('a')?.push(warm(30));
      await farm.whenIdle();
      expect(farm.temperatures('a', 3600)?.series[0]?.temperatures).toEqual([20, 25, 30]);
    });
  });

  describe('host details and config files', () => {
    it('asks the printer for them, and knows nothing of an unknown printer', async () => {
      const { farm } = await setup([printer('a', { everConnected: true })]);
      expect(farm.hostInfo('a')?.hostname).toBe('mittens');
      expect(await farm.configFiles('a')).toEqual([
        { path: 'printer.cfg', sizeBytes: 10, modifiedAt: new Date('2026-10-25T12:00:00Z') },
      ]);
      expect(await farm.readConfigFile('a', 'printer.cfg', 1024)).toBe('[printer]\n');
      await expect(farm.readConfigFile('a', 'printer.cfg', 3)).rejects.toMatchObject({
        problem: 'too_large',
      });
      expect(farm.hostInfo('unknown')).toBeNull();
      expect(await farm.configFiles('unknown')).toBeNull();
      expect(await farm.readConfigFile('unknown', 'printer.cfg', 1024)).toBeNull();
    });
  });

  describe('printer warnings', () => {
    function hot(cpuTemperature: number): PrinterSnapshot {
      const snapshot = online();
      return {
        ...snapshot,
        health: {
          ...snapshot.health,
          host: { cpuTemperature, throttled: [], throttledSinceBoot: [], bootedAtS: null },
        },
      };
    }

    it('logs and notifies a warning once, and clears it after a quiet period', async () => {
      const { store, adapters, farm, clock } = await setup([printer('a', { everConnected: true })]);
      const adapter = adapters.get('a');
      adapter?.push(hot(85));
      adapter?.push(hot(86));
      await farm.whenIdle();
      expect(store.notifications.map((n) => [n.kind, n.reason])).toEqual([
        ['printer_warning', 'host_overheating'],
      ]);
      expect(store.log).toMatchObject([
        { printerId: 'a', condition: 'host_overheating', value: 85, clearedAt: null },
      ]);
      expect(farm.view('a')?.warnings).toEqual([
        {
          id: 'w1',
          condition: 'host_overheating',
          subject: null,
          severity: 'warning',
          message: null,
          value: 85,
          raisedAt: new Date('2026-10-26T01:00:00Z'),
        },
      ]);

      adapter?.push(hot(60));
      await farm.whenIdle();
      expect(farm.view('a')?.warnings).toHaveLength(1);
      clock.advance(WARNING_QUIET_S * 1000);
      adapter?.push(hot(60));
      await farm.whenIdle();
      expect(farm.view('a')?.warnings).toEqual([]);
      expect(store.log[0]?.clearedAt).toEqual(clock.now());
      expect(store.notifications).toHaveLength(1);
    });

    it('logs a Klipper shutdown without a second notification next to the check', async () => {
      const { store, adapters, farm } = await setup([printer('a', { everConnected: true })]);
      adapters.get('a')?.push({
        ...online(),
        klippy: 'shutdown',
        stateMessage: "MCU 'mcu' shutdown: Timer too close",
      });
      await farm.whenIdle();
      expect(store.notifications.map((n) => n.kind)).toEqual(['needs_check']);
      expect(store.log).toMatchObject([
        { condition: 'klipper_shutdown', message: "MCU 'mcu' shutdown: Timer too close" },
      ]);
    });

    it('logs each Klipper shutdown, even two within the quiet period', async () => {
      const { store, adapters, farm, clock } = await setup([printer('a', { everConnected: true })]);
      const adapter = adapters.get('a');
      const shutdown = (stateMessage: string): PrinterSnapshot => ({
        ...online(),
        klippy: 'shutdown',
        stateMessage,
      });
      adapter?.push(shutdown('Heater extruder not heating at expected rate'));
      await farm.whenIdle();
      clock.advance(60_000);
      adapter?.push(online());
      await farm.whenIdle();
      expect(store.log[0]?.clearedAt).toEqual(clock.now());
      clock.advance(60_000);
      adapter?.push(shutdown("MCU 'mcu' shutdown: Timer too close"));
      await farm.whenIdle();
      clock.advance(60_000);
      // Firmware restarted from the shutdown into another one, with no ready moment between.
      adapter?.push(shutdown('Lost communication with MCU'));
      await farm.whenIdle();
      expect(store.log.map((entry) => [entry.message, entry.clearedAt !== null])).toEqual([
        ['Heater extruder not heating at expected rate', true],
        ["MCU 'mcu' shutdown: Timer too close", true],
        ['Lost communication with MCU', false],
      ]);
    });

    it('still publishes and notifies when the error log cannot be written', async () => {
      const { store, adapters, farm, hooks } = await setup([printer('a', { everConnected: true })]);
      const errors: string[] = [];
      farm.setHookErrorHandler((error, tap) => errors.push(`${tap}: ${String(error)}`));
      store.addWarning = async () => {
        throw new Error('the database is napping');
      };
      const published: string[] = [];
      hooks.printerUpdated.tap('test', (view) => {
        published.push(view.state);
      });
      adapters.get('a')?.push({ ...online(), klippy: 'shutdown', stateMessage: 'Purr' });
      await farm.whenIdle();
      adapters.get('a')?.push(emptySnapshot('unreachable'));
      await farm.whenIdle();
      expect(store.notifications.map((n) => n.kind)).toEqual(['needs_check', 'printer_offline']);
      expect(published.length).toBeGreaterThanOrEqual(2);
      expect(errors).toContain('printer-log: Error: the database is napping');
    });

    it('does not raise a warning again after a restart', async () => {
      const { store, adapters, farm } = await setup(
        [printer('a', { everConnected: true })],
        (s) => {
          s.log.push({
            id: 'w1',
            printerId: 'a',
            condition: 'host_overheating',
            subject: null,
            severity: 'warning',
            message: null,
            value: 85,
            raisedAt: new Date('2026-10-25T22:00:00Z'),
            clearedAt: null,
          });
        },
      );
      expect(farm.view('a')?.warnings.map((warning) => warning.id)).toEqual(['w1']);
      adapters.get('a')?.push(hot(85));
      await farm.whenIdle();
      expect(store.notifications).toEqual([]);
      expect(store.log).toHaveLength(1);
    });

    it('logs and notifies a dip since boot once, without showing it as active', async () => {
      const { store, adapters, farm, clock } = await setup([printer('a', { everConnected: true })]);
      const dipped: PrinterSnapshot = {
        ...online(),
        health: {
          ...online().health,
          host: {
            cpuTemperature: 50,
            throttled: [],
            throttledSinceBoot: ['under_voltage'],
            bootedAtS: 1_793_070_000,
          },
        },
      };
      adapters.get('a')?.push(dipped);
      clock.advance(WARNING_QUIET_S * 3000);
      adapters.get('a')?.push(dipped);
      await farm.whenIdle();
      expect(store.notifications.map((n) => [n.kind, n.reason])).toEqual([
        ['printer_warning', 'host_under_voltage_since_boot'],
      ]);
      expect(store.log).toMatchObject([
        { condition: 'host_under_voltage_since_boot', value: 1_793_070_000 },
      ]);
      expect(farm.view('a')?.warnings).toEqual([]);
    });

    it('judges against the limits it is given', async () => {
      const { store, adapters, farm } = await setup([printer('a', { everConnected: true })]);
      farm.setHealthLimits({ hostTemperatureC: 90, mcuTemperatureC: 90 });
      adapters.get('a')?.push(hot(85));
      await farm.whenIdle();
      expect(store.log).toEqual([]);
    });

    it('keeps open warnings when a printer reconnects with a new address', async () => {
      const { adapters, farm } = await setup([printer('a', { everConnected: true })]);
      adapters.get('a')?.push(hot(85));
      await farm.whenIdle();
      await farm.reload('a');
      expect(farm.view('a')?.warnings.map((warning) => warning.condition)).toEqual([
        'host_overheating',
      ]);
    });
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

describe('clearing hold', () => {
  const whiskers = { userId: 'u-whiskers', username: 'whiskers' };
  const mittens = { userId: 'u-mittens', username: 'mittens' };
  const at = (time: string) => new Date(`2026-10-26T${time}Z`);

  it('leaves no hold check running when the start fails', async () => {
    vi.useFakeTimers();
    try {
      const store = new MemoryStore();
      store.listPrinters = () => Promise.reject(new Error('database gone'));
      const farm = new FarmRuntime({
        store,
        hooks: createFarmHooks(),
        clock: new FakeClock(at('01:00:00')),
        adapters: () => new FakeAdapter(),
      });
      await expect(farm.start()).rejects.toThrow('database gone');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('has no hold on a new farm', async () => {
    const { farm } = await setup([]);
    expect(farm.hold()).toBeNull();
  });

  it('sets a hold, stores it and publishes it', async () => {
    const { store, farm, hooks } = await setup([]);
    const seen: Array<ClearingHold | null> = [];
    hooks.holdChanged.tap('test', (hold) => {
      seen.push(hold);
    });
    const hold = await farm.setHold({
      note: '  visitors on site ',
      endsAt: at('03:00:00'),
      by: whiskers,
    });
    expect(hold).toEqual({
      id: 'h1',
      note: 'visitors on site',
      setById: 'u-whiskers',
      setBy: 'whiskers',
      startedAt: at('01:00:00'),
      endsAt: at('03:00:00'),
    });
    expect(farm.hold()).toEqual(hold);
    expect(store.holds).toHaveLength(1);
    expect(seen).toEqual([hold]);
  });

  it('changes the open hold instead of starting another, naming who changed it', async () => {
    const { store, farm, clock } = await setup([]);
    await farm.setHold({ note: 'visitors on site', endsAt: null, by: whiskers });
    clock.advance(10 * 60_000);
    const changed = await farm.setHold({
      note: 'film crew',
      endsAt: at('02:00:00'),
      by: mittens,
    });
    expect(changed).toMatchObject({
      id: 'h1',
      note: 'film crew',
      setBy: 'mittens',
      setById: 'u-mittens',
      startedAt: at('01:00:00'),
      endsAt: at('02:00:00'),
    });
    expect(store.holds).toHaveLength(1);
  });

  it('keeps the end of the hold in force when a change gives none, and clears it on null', async () => {
    const { farm } = await setup([]);
    await farm.setHold({ note: 'visitors on site', endsAt: at('03:00:00'), by: whiskers });
    const kept = await farm.setHold({ note: 'film crew', by: mittens });
    expect(kept).toMatchObject({ note: 'film crew', endsAt: at('03:00:00') });
    const open = await farm.setHold({ note: 'film crew', endsAt: null, by: mittens });
    expect(open.endsAt).toBeNull();
    await farm.endHold(mittens);
    expect((await farm.setHold({ note: 'open day', by: whiskers })).endsAt).toBeNull();
  });

  it('refuses an empty or long note and an end time that is not in the future', async () => {
    const { farm } = await setup([]);
    await expect(farm.setHold({ note: '   ', endsAt: null, by: whiskers })).rejects.toBeInstanceOf(
      HoldRuleError,
    );
    await expect(
      farm.setHold({ note: 'x'.repeat(201), endsAt: null, by: whiskers }),
    ).rejects.toBeInstanceOf(HoldRuleError);
    await expect(
      farm.setHold({ note: 'visitors', endsAt: at('01:00:00'), by: whiskers }),
    ).rejects.toBeInstanceOf(HoldRuleError);
    expect(farm.hold()).toBeNull();
  });

  it('ends a hold by hand and records who ended it', async () => {
    const { store, farm, hooks, clock } = await setup([]);
    await farm.setHold({ note: 'visitors on site', endsAt: null, by: whiskers });
    const seen: Array<ClearingHold | null> = [];
    hooks.holdChanged.tap('test', (hold) => {
      seen.push(hold);
    });
    clock.advance(30 * 60_000);
    const ended = await farm.endHold(mittens);
    expect(ended?.id).toBe('h1');
    expect(farm.hold()).toBeNull();
    expect(store.holds[0]).toMatchObject({ endedAt: at('01:30:00'), endedBy: 'mittens' });
    expect(seen).toEqual([null]);
    expect(await farm.endHold(mittens)).toBeNull();
  });

  it('stops holding at its end time and records the end once', async () => {
    const { store, farm, hooks, clock } = await setup([]);
    await farm.setHold({ note: 'visitors on site', endsAt: at('02:00:00'), by: whiskers });
    const seen: Array<ClearingHold | null> = [];
    hooks.holdChanged.tap('test', (hold) => {
      seen.push(hold);
    });
    clock.set(at('01:59:59'));
    await farm.expireHold();
    expect(farm.hold()).not.toBeNull();
    expect(seen).toEqual([]);

    clock.set(at('02:00:00'));
    // The effects stop at the end time, before the end is recorded.
    expect(farm.hold()).toBeNull();
    await farm.expireHold();
    await farm.expireHold();
    expect(store.holds[0]).toMatchObject({ endedAt: at('02:00:00'), endedBy: null });
    expect(seen).toEqual([null]);
  });

  it('starts a new hold once the old one has run out', async () => {
    const { store, farm, clock } = await setup([]);
    await farm.setHold({ note: 'visitors on site', endsAt: at('02:00:00'), by: whiskers });
    clock.set(at('02:30:00'));
    const next = await farm.setHold({ note: 'film crew', endsAt: null, by: mittens });
    expect(next.id).toBe('h2');
    expect(store.holds[0]).toMatchObject({ endedAt: at('02:00:00'), endedBy: null });
  });

  it('keeps a hold across a restart and ends one that ran out while the manager was down', async () => {
    const kept = await setup([], (store) => {
      store.holds.push({
        id: 'h1',
        note: 'visitors on site',
        setById: null,
        setBy: 'whiskers',
        startedAt: at('00:00:00'),
        endsAt: null,
        endedAt: null,
        endedBy: null,
      });
    });
    expect(kept.farm.hold()?.setBy).toBe('whiskers');

    const ran = await setup([], (store) => {
      store.holds.push({
        id: 'h1',
        note: 'visitors on site',
        setById: null,
        setBy: 'whiskers',
        startedAt: at('00:00:00'),
        endsAt: at('00:30:00'),
        endedAt: null,
        endedBy: null,
      });
    });
    expect(ran.farm.hold()).toBeNull();
    expect(ran.store.holds[0]).toMatchObject({ endedAt: at('00:30:00'), endedBy: null });
  });

  it('records a plate cleared during a hold, as a visit: the hold warns, it does not refuse', async () => {
    const { adapters, farm } = await setup([
      printer('a', { everConnected: true, plateCleared: false, lastJobState: 'complete' }),
    ]);
    adapters.get('a')?.push(online('complete'));
    await farm.whenIdle();
    await farm.setHold({ note: 'visitors on site', endsAt: at('02:00:00'), by: whiskers });

    const [cleared] = await farm.clearPlates(['a']);
    expect(cleared?.state).toBe('idle');
    expect(farm.lastVisitAt()).toEqual(at('01:00:00'));
    expect(farm.hold()?.note).toBe('visitors on site');
  });

  it('still lets a person confirm checks during a hold, as a visit', async () => {
    const { farm } = await setup([
      printer('a', { everConnected: true, needsCheck: { reason: 'print_failed' } }),
    ]);
    await farm.setHold({ note: 'visitors on site', endsAt: null, by: whiskers });
    const [checked] = await farm.clearNeedsCheck(['a']);
    expect(checked?.needsCheck).toBeNull();
    expect(farm.lastVisitAt()).toEqual(at('01:00:00'));
  });

  it('announces setting, changing and ending a hold as farm notifications', async () => {
    const { store, farm, hooks, clock } = await setup([]);
    const published: string[] = [];
    hooks.notification.tap('test', (notification) => {
      published.push(notification.kind);
    });
    await farm.setHold({ note: 'visitors on site', endsAt: at('03:00:00'), by: whiskers });
    await farm.setHold({ note: 'film crew', endsAt: at('04:00:00'), by: mittens });
    clock.advance(60_000);
    await farm.endHold(whiskers);
    await farm.setHold({ note: 'open day', endsAt: at('02:00:00'), by: mittens });
    clock.set(at('02:00:00'));
    await farm.expireHold();

    const hold = (by: string | null, note: string, endsAt: Date | null) => ({ by, note, endsAt });
    expect(store.notifications.map((n) => [n.kind, n.printerId, n.printerName, n.hold])).toEqual([
      ['clearing_hold_set', null, '', hold('whiskers', 'visitors on site', at('03:00:00'))],
      ['clearing_hold_changed', null, '', hold('mittens', 'film crew', at('04:00:00'))],
      ['clearing_hold_ended', null, '', hold('whiskers', 'film crew', at('04:00:00'))],
      ['clearing_hold_set', null, '', hold('mittens', 'open day', at('02:00:00'))],
      ['clearing_hold_ended', null, '', hold(null, 'open day', at('02:00:00'))],
    ]);
    expect(published).toHaveLength(5);
    expect(store.notifications.every((n) => n.reason === null)).toBe(true);
  });

  it('gives printer notifications no hold', async () => {
    const { store, adapters, farm } = await setup([printer('a')]);
    adapters.get('a')?.push(online());
    await farm.whenIdle();
    expect(store.notifications.map((n) => n.hold)).toEqual([null]);
  });

  it('checks for a hold that ran out on its own', async () => {
    const store = new MemoryStore();
    const clock = new FakeClock(at('01:00:00'));
    const farm = new FarmRuntime({
      store,
      hooks: createFarmHooks(),
      clock,
      adapters: () => new FakeAdapter(),
      holdCheckMs: 5,
    });
    await farm.start();
    await farm.setHold({ note: 'visitors on site', endsAt: at('01:10:00'), by: whiskers });
    clock.set(at('01:10:00'));
    await expect.poll(() => store.holds[0]?.endedAt).toEqual(at('01:10:00'));
    await farm.stop();
  });
});

describe('on my way', () => {
  const whiskers = { userId: 'u-whiskers', username: 'whiskers' };
  const mittens = { userId: 'u-mittens', username: 'mittens' };
  const at = (time: string) => new Date(`2026-10-26T${time}Z`);
  const HALF_HOUR_S = 30 * 60;

  function watch(hooks: ReturnType<typeof createFarmHooks>): Array<OnMyWay | null> {
    const seen: Array<OnMyWay | null> = [];
    hooks.onMyWayChanged.tap('test', (way) => {
      seen.push(way);
    });
    return seen;
  }

  it('has nobody on the way on a new farm', async () => {
    const { farm } = await setup([]);
    expect(farm.onMyWay()).toBeNull();
    expect(farm.lastMissedAt()).toBeNull();
  });

  it('records who is on the way, since when and until when, and publishes it', async () => {
    const { store, farm, hooks } = await setup([]);
    const seen = watch(hooks);
    const way = await farm.goOnMyWay({ by: whiskers, forS: HALF_HOUR_S });
    expect(way).toEqual({
      id: 'w1',
      userId: 'u-whiskers',
      username: 'whiskers',
      since: at('01:00:00'),
      until: at('01:30:00'),
    });
    expect(farm.onMyWay()).toEqual(way);
    expect(store.ways).toHaveLength(1);
    expect(seen).toEqual([way]);
  });

  it('lets someone else take over, which is no miss', async () => {
    const { store, farm, hooks, clock } = await setup([]);
    await farm.goOnMyWay({ by: whiskers, forS: HALF_HOUR_S });
    const seen = watch(hooks);
    clock.advance(5 * 60_000);
    const way = await farm.goOnMyWay({ by: mittens, forS: HALF_HOUR_S });
    expect(way).toMatchObject({ id: 'w2', username: 'mittens', since: at('01:05:00') });
    expect(store.ways[0]).toMatchObject({ endedAt: at('01:05:00'), endReason: 'replaced' });
    expect(farm.lastMissedAt()).toBeNull();
    expect(seen).toEqual([way]);
  });

  it('lets only the person on the way cancel, and a cancel is a miss', async () => {
    const { store, farm, hooks, clock } = await setup([]);
    await farm.goOnMyWay({ by: whiskers, forS: HALF_HOUR_S });
    const seen = watch(hooks);
    expect(await farm.cancelOnMyWay(mittens.userId)).toBeNull();
    expect(farm.onMyWay()?.username).toBe('whiskers');

    clock.advance(10 * 60_000);
    const ended = await farm.cancelOnMyWay(whiskers.userId);
    expect(ended?.id).toBe('w1');
    expect(farm.onMyWay()).toBeNull();
    expect(farm.lastMissedAt()).toEqual(at('01:10:00'));
    expect(store.ways[0]).toMatchObject({
      endedAt: at('01:10:00'),
      endReason: 'cancelled',
      remindsAgain: true,
    });
    expect(seen).toEqual([null]);
    expect(await farm.cancelOnMyWay(whiskers.userId)).toBeNull();
  });

  it('does not count a cancel within two minutes of answering as a miss', async () => {
    const { store, farm, clock } = await setup([]);
    await farm.goOnMyWay({ by: whiskers, forS: HALF_HOUR_S });
    clock.advance(119_000);
    await farm.cancelOnMyWay(whiskers.userId);
    expect(farm.lastMissedAt()).toBeNull();
    expect(store.ways[0]).toMatchObject({ endReason: 'cancelled', remindsAgain: false });

    await farm.goOnMyWay({ by: whiskers, forS: HALF_HOUR_S });
    clock.advance(120_000);
    await farm.cancelOnMyWay(whiskers.userId);
    expect(farm.lastMissedAt()).toEqual(at('01:03:59'));
  });

  it('reminds everyone again at most once in five minutes', async () => {
    const { store, farm, clock } = await setup([]);
    const missAfter = async (minutes: number) => {
      await farm.goOnMyWay({ by: whiskers, forS: HALF_HOUR_S });
      clock.advance(minutes * 60_000);
      await farm.cancelOnMyWay(whiskers.userId);
    };
    await missAfter(3);
    expect(farm.lastMissedAt()).toEqual(at('01:03:00'));
    await missAfter(3);
    expect(farm.lastMissedAt()).toEqual(at('01:03:00'));
    expect(store.ways[1]).toMatchObject({ endReason: 'cancelled', remindsAgain: false });
    await missAfter(2);
    expect(farm.lastMissedAt()).toEqual(at('01:08:00'));
  });

  it('ends when anyone records a visit on a printer in service', async () => {
    const { store, farm, hooks, clock } = await setup([
      printer('a', { everConnected: true, needsCheck: { reason: 'print_failed' } }),
      printer('b', {
        everConnected: true,
        mode: 'out_of_service',
        needsCheck: { reason: 'print_failed' },
      }),
    ]);
    await farm.goOnMyWay({ by: whiskers, forS: HALF_HOUR_S });
    const seen = watch(hooks);
    // Work on a printer out of service is no visit.
    await farm.clearNeedsCheck(['b']);
    expect(farm.onMyWay()).not.toBeNull();

    clock.advance(20 * 60_000);
    await farm.clearNeedsCheck(['a']);
    expect(farm.onMyWay()).toBeNull();
    expect(store.ways[0]).toMatchObject({ endedAt: at('01:20:00'), endReason: 'visit' });
    expect(farm.lastMissedAt()).toBeNull();
    expect(seen).toEqual([null]);
  });

  it('ends when a new print starts on a plate that waited, as that plate was cleared', async () => {
    // Spec 4.2.12: a print started without the manager counts as a cleared plate, so it is a visit.
    const { adapters, store, farm, clock } = await setup([
      printer('a', { everConnected: true, plateCleared: false, lastJobState: 'complete' }),
      printer('b', { everConnected: true }),
      printer('c', {
        everConnected: true,
        mode: 'out_of_service',
        plateCleared: false,
        lastJobState: 'complete',
      }),
    ]);
    adapters.get('a')?.push(online('complete'));
    adapters.get('b')?.push(online());
    adapters.get('c')?.push(online('complete'));
    await farm.whenIdle();
    await farm.goOnMyWay({ by: whiskers, forS: HALF_HOUR_S });

    // A print on a plate that was already clear, or on a printer out of service, is no visit.
    adapters.get('b')?.push(online('printing'));
    adapters.get('c')?.push(online('printing'));
    await farm.whenIdle();
    expect(farm.onMyWay()).not.toBeNull();
    expect(farm.lastVisitAt()).toBeNull();

    clock.advance(12 * 60_000);
    adapters.get('a')?.push(online('printing'));
    await farm.whenIdle();
    expect(farm.onMyWay()).toBeNull();
    expect(farm.lastVisitAt()).toEqual(at('01:12:00'));
    expect(store.ways[0]).toMatchObject({ endedAt: at('01:12:00'), endReason: 'visit' });
  });

  it('ends only once the printers of the visit are updated', async () => {
    const { adapters, farm, hooks } = await setup([
      printer('a', { everConnected: true, needsCheck: { reason: 'print_failed' } }),
      printer('b', { everConnected: true, plateCleared: false, lastJobState: 'complete' }),
    ]);
    adapters.get('b')?.push(online('complete'));
    await farm.whenIdle();
    const seen: unknown[] = [];
    hooks.onMyWayChanged.tap('test', (way) => {
      if (way === null) seen.push([farm.view('a')?.needsCheck, farm.view('b')?.state]);
    });
    await farm.goOnMyWay({ by: whiskers, forS: HALF_HOUR_S });
    await farm.clearNeedsCheck(['a']);
    await farm.goOnMyWay({ by: whiskers, forS: HALF_HOUR_S });
    await farm.clearPlates(['b']);
    expect(seen).toEqual([
      [null, 'awaiting_clear'],
      [null, 'idle'],
    ]);
  });

  it('ends with a cleared plate too', async () => {
    const { adapters, store, farm } = await setup([
      printer('a', { everConnected: true, plateCleared: false, lastJobState: 'complete' }),
    ]);
    adapters.get('a')?.push(online('complete'));
    await farm.whenIdle();
    await farm.goOnMyWay({ by: whiskers, forS: HALF_HOUR_S });
    await farm.clearPlates(['a']);
    expect(store.ways[0]?.endReason).toBe('visit');
  });

  it('stops at its end time and records the miss once', async () => {
    const { store, farm, hooks, clock } = await setup([]);
    await farm.goOnMyWay({ by: whiskers, forS: HALF_HOUR_S });
    const seen = watch(hooks);
    clock.set(at('01:29:59'));
    await farm.expireOnMyWay();
    expect(farm.onMyWay()).not.toBeNull();

    clock.set(at('01:30:00'));
    // Nobody is on the way from the end time on, before the end is recorded.
    expect(farm.onMyWay()).toBeNull();
    expect(farm.lastMissedAt()).toEqual(at('01:30:00'));
    await farm.expireOnMyWay();
    await farm.expireOnMyWay();
    expect(store.ways[0]).toMatchObject({ endedAt: at('01:30:00'), endReason: 'timed_out' });
    expect(seen).toEqual([null]);
  });

  it('keeps the state across a restart and ends one that ran out while the manager was down', async () => {
    const stored = (until: string) => ({
      id: 'w1',
      userId: null,
      username: 'whiskers',
      since: at('00:00:00'),
      until: at(until),
      endedAt: null,
      endReason: null,
      remindsAgain: false,
    });
    const kept = await setup([], (store) => {
      store.ways.push(stored('01:20:00'));
    });
    expect(kept.farm.onMyWay()?.username).toBe('whiskers');

    const ran = await setup([], (store) => {
      store.ways.push({
        ...stored('00:10:00'),
        id: 'w0',
        endedAt: at('00:05:00'),
        endReason: 'cancelled',
        remindsAgain: true,
      });
      store.ways.push(stored('00:30:00'));
    });
    expect(ran.farm.onMyWay()).toBeNull();
    expect(ran.store.ways[1]).toMatchObject({ endedAt: at('00:30:00'), endReason: 'timed_out' });
    expect(ran.farm.lastMissedAt()).toEqual(at('00:30:00'));
  });

  it('checks for one that ran out on its own', async () => {
    const store = new MemoryStore();
    const clock = new FakeClock(at('01:00:00'));
    const farm = new FarmRuntime({
      store,
      hooks: createFarmHooks(),
      clock,
      adapters: () => new FakeAdapter(),
      holdCheckMs: 5,
    });
    await farm.start();
    await farm.goOnMyWay({ by: whiskers, forS: 60 });
    clock.set(at('01:01:00'));
    await expect.poll(() => store.ways[0]?.endReason).toBe('timed_out');
    await farm.stop();
  });
});
