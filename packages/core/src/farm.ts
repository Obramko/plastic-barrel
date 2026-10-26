import { type Capability, emptySnapshot, type PrinterAdapter } from './adapter.ts';
import type { Clock } from './clock.ts';
import { estimateRemainingS } from './eta.ts';
import {
  callSafely,
  type FarmHooks,
  type FarmNotification,
  type NotificationKind,
  type PrinterView,
} from './hooks.ts';
import {
  applySnapshot,
  clearNeedsCheck,
  type JobState,
  type KlippyState,
  type NeedsCheckReason,
  type PrinterMode,
  type PrinterRuntime,
  type PrinterSnapshot,
  setMode,
  technicalState,
} from './printer.ts';
import { waitsForPerson } from './visit.ts';

/** A printer as storage knows it. The API key is fetched separately and only for the adapter. */
export interface StoredPrinter {
  id: string;
  name: string;
  adapter: string;
  baseUrl: string;
  tags: string[];
  grid: { x: number; y: number } | null;
  mode: PrinterMode;
  needsCheck: { reason: NeedsCheckReason } | null;
  everConnected: boolean;
  plateCleared: boolean;
  lastJobState: JobState | null;
  lastKlippy: KlippyState | null;
}

/** The whole printer runtime is stored, so a restart does not replay old jobs as new ones. */
export type StoredRuntime = PrinterRuntime;

export interface FarmStore {
  listPrinters(): Promise<StoredPrinter[]>;
  getSecret(id: string): Promise<string | null>;
  saveRuntime(id: string, runtime: StoredRuntime): Promise<void>;
  /** Records that the manager is running; true when the previous run never stopped cleanly. */
  markRunning(): Promise<boolean>;
  markStopped(): Promise<void>;
  addNotification(notification: Omit<FarmNotification, 'id'>): Promise<FarmNotification>;
}

export type AdapterFactory = (printer: StoredPrinter, secret: string | null) => PrinterAdapter;

export interface FarmDeps {
  store: FarmStore;
  adapters: AdapterFactory;
  hooks: FarmHooks;
  clock: Clock;
  onHookError?: (error: unknown, tapName: string) => void;
}

interface Entry {
  printer: StoredPrinter;
  adapter: PrinterAdapter;
  unsubscribe: () => void;
  snapshot: PrinterSnapshot;
  runtime: PrinterRuntime;
  capabilities: Capability[];
  offlineNotified: boolean;
  /** Since when the printer waits for a person; see `PrinterView.waitingSince`. */
  waitingSince: Date | null;
  queue: Promise<void>;
}

const FINISH_NOTIFICATIONS: Partial<Record<JobState, NotificationKind>> = {
  complete: 'print_finished',
  cancelled: 'print_cancelled',
  error: 'print_failed',
};

function storedRuntime(runtime: PrinterRuntime): StoredRuntime {
  return { ...runtime };
}

function sameStored(a: PrinterRuntime, b: PrinterRuntime): boolean {
  return (
    a.mode === b.mode &&
    a.needsCheck?.reason === b.needsCheck?.reason &&
    a.everConnected === b.everConnected &&
    a.plateCleared === b.plateCleared &&
    a.lastJobState === b.lastJobState &&
    a.lastKlippy === b.lastKlippy
  );
}

/**
 * Owns one adapter per printer, folds their snapshots into the printer runtime, persists what must
 * survive a restart and publishes views and notifications through the hooks.
 */
export class FarmRuntime {
  readonly #deps: FarmDeps;
  readonly #entries = new Map<string, Entry>();
  /** Reloads and runtime changes of one printer run one at a time, in call order. */
  readonly #exclusive = new Map<string, Promise<void>>();
  #onHookError: ((error: unknown, tapName: string) => void) | undefined;

  constructor(deps: FarmDeps) {
    this.#deps = deps;
    this.#onHookError = deps.onHookError;
  }

  async start(): Promise<void> {
    const previousRunUnclean = await this.#deps.store.markRunning();
    for (const printer of await this.#deps.store.listPrinters()) {
      const entry = await this.#open(printer);
      if (previousRunUnclean && entry.runtime.needsCheck === null) {
        entry.runtime = { ...entry.runtime, needsCheck: { reason: 'unclean_shutdown' } };
        this.#trackWaiting(entry);
        await this.#deps.store.saveRuntime(printer.id, storedRuntime(entry.runtime));
      }
    }
  }

  async stop(): Promise<void> {
    await this.whenIdle();
    await Promise.all([...this.#entries.values()].map((entry) => this.#close(entry)));
    this.#entries.clear();
    await this.#deps.store.markStopped();
  }

  /** Resolves when every queued snapshot has been processed. */
  async whenIdle(): Promise<void> {
    await Promise.all([...this.#entries.values()].map((entry) => entry.queue));
  }

  views(): PrinterView[] {
    return [...this.#entries.values()].map((entry) => this.#view(entry));
  }

  view(id: string): PrinterView | null {
    const entry = this.#entries.get(id);
    return entry === undefined ? null : this.#view(entry);
  }

  /**
   * Re-reads one printer from storage after it was created, changed or deleted. Storage is read only
   * after the old adapter has stopped and its queue has drained, so no change made meanwhile is lost.
   * A printer that waits for a person keeps waiting since the same time.
   */
  async reload(id: string): Promise<void> {
    await this.#runExclusive(id, async () => {
      const existing = this.#entries.get(id);
      const waitingSince = existing?.waitingSince ?? null;
      if (existing !== undefined) {
        await this.#close(existing);
        await existing.queue;
        this.#entries.delete(id);
      }
      const printer = (await this.#deps.store.listPrinters()).find(
        (candidate) => candidate.id === id,
      );
      if (printer !== undefined) {
        await this.#open(printer, waitingSince);
      }
    });
  }

  async setMode(id: string, mode: PrinterMode): Promise<PrinterView> {
    return this.#update(id, (runtime) => setMode(runtime, mode));
  }

  async clearNeedsCheck(ids: string[]): Promise<PrinterView[]> {
    const views: PrinterView[] = [];
    for (const id of ids) views.push(await this.#update(id, clearNeedsCheck));
    return views;
  }

  async #open(printer: StoredPrinter, waitingSince: Date | null = null): Promise<Entry> {
    const secret = await this.#deps.store.getSecret(printer.id);
    const adapter = this.#deps.adapters(printer, secret);
    const entry: Entry = {
      printer,
      adapter,
      unsubscribe: () => {},
      snapshot: emptySnapshot(),
      runtime: {
        mode: printer.mode,
        needsCheck: printer.needsCheck,
        everConnected: printer.everConnected,
        plateCleared: printer.plateCleared,
        lastJobState: printer.lastJobState,
        lastKlippy: printer.lastKlippy,
      },
      capabilities: [],
      offlineNotified: false,
      waitingSince,
      queue: Promise.resolve(),
    };
    this.#trackWaiting(entry);
    entry.unsubscribe = adapter.subscribe((event) => {
      this.#enqueue(entry, async () => {
        if (event.type === 'snapshot') {
          await this.#onSnapshot(entry, event.snapshot);
        } else if (event.type === 'capabilities') {
          entry.capabilities = [...event.capabilities].sort();
          await this.#publish(entry);
        }
      }).catch((error: unknown) => this.#hookError(error, 'farm-runtime'));
    });
    this.#entries.set(printer.id, entry);
    adapter.start();
    return entry;
  }

  async #close(entry: Entry): Promise<void> {
    entry.unsubscribe();
    await entry.adapter.stop();
  }

  async #onSnapshot(entry: Entry, snapshot: PrinterSnapshot): Promise<void> {
    const previous = entry.runtime;
    const previousConnection = entry.snapshot.connection;
    const next = applySnapshot(previous, snapshot);
    entry.snapshot = snapshot;
    entry.runtime = next;
    if (!sameStored(previous, next)) {
      await this.#deps.store.saveRuntime(entry.printer.id, storedRuntime(next));
    }
    await this.#publish(entry);

    if (previous.needsCheck === null && next.needsCheck !== null) {
      await this.#notify(entry, 'needs_check');
    }
    const finished =
      next.lastJobState !== previous.lastJobState &&
      (previous.lastJobState === 'printing' || previous.lastJobState === 'paused') &&
      next.lastJobState !== null
        ? FINISH_NOTIFICATIONS[next.lastJobState]
        : undefined;
    if (finished !== undefined) {
      await this.#notify(entry, finished);
    }
    if (previousConnection === 'online' && snapshot.connection === 'unreachable') {
      entry.offlineNotified = true;
      await this.#notify(entry, 'printer_offline');
    } else if (snapshot.connection === 'online' && entry.offlineNotified) {
      entry.offlineNotified = false;
      await this.#notify(entry, 'printer_online');
    }
  }

  /** Runs `task` after every earlier reload or change of the same printer has finished. */
  #runExclusive<T>(id: string, task: () => Promise<T>): Promise<T> {
    const run = (this.#exclusive.get(id) ?? Promise.resolve()).then(task);
    const tail = run.then(
      () => {},
      () => {},
    );
    this.#exclusive.set(id, tail);
    void tail.then(() => {
      if (this.#exclusive.get(id) === tail) this.#exclusive.delete(id);
    });
    return run;
  }

  /** Runs `task` in the printer's event queue, after every snapshot that arrived before it. */
  #enqueue<T>(entry: Entry, task: () => Promise<T>): Promise<T> {
    const run = entry.queue.then(task);
    entry.queue = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  async #update(
    id: string,
    change: (runtime: PrinterRuntime) => PrinterRuntime,
  ): Promise<PrinterView> {
    return this.#runExclusive(id, async () => {
      const entry = this.#entries.get(id);
      if (entry === undefined) throw new Error(`Unknown printer ${id}`);
      return this.#enqueue(entry, async () => {
        const previous = entry.runtime;
        entry.runtime = change(previous);
        await this.#deps.store.saveRuntime(id, storedRuntime(entry.runtime));
        await this.#publish(entry);
        if (previous.needsCheck === null && entry.runtime.needsCheck !== null) {
          await this.#notify(entry, 'needs_check');
        }
        return this.#view(entry);
      });
    });
  }

  /**
   * Starts the wait when the printer begins to need a person and ends it when it no longer does.
   * While the printer is offline nobody knows, so a wait that has begun goes on.
   */
  #trackWaiting(entry: Entry): void {
    const state = technicalState(entry.snapshot, entry.runtime);
    if (waitsForPerson({ needsCheck: entry.runtime.needsCheck, state })) {
      entry.waitingSince ??= this.#deps.clock.now();
    } else if (state !== 'offline') {
      entry.waitingSince = null;
    }
  }

  #view(entry: Entry): PrinterView {
    const remainingS = estimateRemainingS(entry.snapshot.job);
    return {
      id: entry.printer.id,
      name: entry.printer.name,
      tags: entry.printer.tags,
      grid: entry.printer.grid,
      mode: entry.runtime.mode,
      needsCheck: entry.runtime.needsCheck,
      state: technicalState(entry.snapshot, entry.runtime),
      snapshot: entry.snapshot,
      capabilities: entry.capabilities,
      remainingS,
      endsAt:
        remainingS === null ? null : new Date(this.#deps.clock.now().getTime() + remainingS * 1000),
      waitingSince: entry.waitingSince,
    };
  }

  async #publish(entry: Entry): Promise<void> {
    this.#trackWaiting(entry);
    await callSafely(this.#deps.hooks.printerUpdated, this.#view(entry), (error, tap) =>
      this.#hookError(error, tap),
    );
  }

  async #notify(entry: Entry, kind: NotificationKind): Promise<void> {
    const notification = await this.#deps.store.addNotification({
      kind,
      printerId: entry.printer.id,
      printerName: entry.printer.name,
      createdAt: this.#deps.clock.now(),
    });
    await callSafely(this.#deps.hooks.notification, notification, (error, tap) =>
      this.#hookError(error, tap),
    );
  }

  #hookError(error: unknown, tapName: string): void {
    this.#onHookError?.(error, tapName);
  }

  /** Where errors from hook listeners go; usually the server log. */
  setHookErrorHandler(handler: (error: unknown, tapName: string) => void): void {
    this.#onHookError = handler;
  }
}
