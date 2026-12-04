import type { Clock, FarmHooks, FarmRuntime, PrinterView } from '@plastic-barrel/core';
import type { DowntimeKind, PrinterDowntimeRepository } from '@plastic-barrel/db';

const TAP = 'downtime-recorder';
const KINDS: readonly DowntimeKind[] = ['offline', 'error', 'out_of_service'];

export interface DowntimeRecorderDeps {
  farm: Pick<FarmRuntime, 'views'>;
  hooks: Pick<FarmHooks, 'printerUpdated' | 'printerRemoved'>;
  printerDowntime: Pick<PrinterDowntimeRepository, 'open' | 'begin' | 'end'>;
  clock: Clock;
  onHookError: (error: unknown, tap: string) => void;
}

/**
 * Whether the printer cannot print for each reason now; undefined where the view cannot tell, as
 * while the farm is still connecting to it, so what was recorded before stays.
 */
function holding(view: PrinterView): Partial<Record<DowntimeKind, boolean>> {
  const connecting = view.snapshot.connection === 'connecting';
  return {
    ...(connecting ? {} : { offline: view.state === 'offline' }),
    error: view.state === 'error',
    out_of_service: view.mode === 'out_of_service',
  };
}

/**
 * Records when each printer could not print, for the statistics per printer: a span opens when the
 * printer goes out of reach, Klipper stops in error or a person sets it out of service, and closes
 * when the farm sees it back. A span open when the server stopped stays open until the printer is
 * seen again, so the time the server was down counts as the printer's.
 */
export class DowntimeRecorder {
  readonly #deps: DowntimeRecorderDeps;
  /** The open spans by printer, as the farm last wrote them. */
  readonly #open = new Map<string, Set<DowntimeKind>>();
  /** Writes per printer, one after another, so a quick change does not overtake the one before. */
  readonly #queue = new Map<string, Promise<void>>();

  constructor(deps: DowntimeRecorderDeps) {
    this.#deps = deps;
  }

  /** Reads the spans still open, compares them with the printers now, and follows the updates. */
  async start(): Promise<void> {
    for (const span of await this.#deps.printerDowntime.open()) {
      this.#kinds(span.printerId).add(span.kind);
    }
    this.#deps.hooks.printerUpdated.tapPromise(TAP, async (view) => {
      this.#consider(view);
    });
    this.#deps.hooks.printerRemoved.tapPromise(TAP, async ({ id }) => {
      this.#enqueue(id, async () => {
        const at = this.#deps.clock.now();
        for (const kind of this.#open.get(id) ?? []) {
          await this.#deps.printerDowntime.end(id, kind, at);
        }
        this.#open.delete(id);
      });
    });
    for (const view of this.#deps.farm.views()) this.#consider(view);
    await this.whenIdle();
  }

  /** Resolves once every write asked for so far is done. */
  async whenIdle(): Promise<void> {
    for (;;) {
      const pending = [...this.#queue.values()];
      if (pending.length === 0) return;
      await Promise.allSettled(pending);
    }
  }

  #kinds(printerId: string): Set<DowntimeKind> {
    let kinds = this.#open.get(printerId);
    if (kinds === undefined) {
      kinds = new Set();
      this.#open.set(printerId, kinds);
    }
    return kinds;
  }

  #consider(view: PrinterView): void {
    const now = holding(view);
    const open = this.#kinds(view.id);
    const changes = KINDS.flatMap((kind) => {
      const holds = now[kind];
      if (holds === undefined || holds === open.has(kind)) return [];
      return [{ kind, holds }];
    });
    if (changes.length === 0) return;
    for (const { kind, holds } of changes) {
      if (holds) open.add(kind);
      else open.delete(kind);
    }
    const at = this.#deps.clock.now();
    this.#enqueue(view.id, async () => {
      for (const { kind, holds } of changes) {
        if (holds) await this.#deps.printerDowntime.begin(view.id, kind, at);
        else await this.#deps.printerDowntime.end(view.id, kind, at);
      }
    });
  }

  #enqueue(printerId: string, write: () => Promise<void>): void {
    const before = this.#queue.get(printerId) ?? Promise.resolve();
    const next = before
      .then(write)
      .catch((error: unknown) => this.#deps.onHookError(error, TAP))
      .finally(() => {
        if (this.#queue.get(printerId) === next) this.#queue.delete(printerId);
      });
    this.#queue.set(printerId, next);
  }
}
