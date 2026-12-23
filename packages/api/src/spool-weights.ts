import {
  type Clock,
  closeLeg,
  type DensityCorrection,
  densityAtUse,
  type FarmHooks,
  type FarmRuntime,
  type PrinterDensityOf,
  type PrinterView,
  type SpoolmanFilament,
  type SpoolmanStockSpool,
  type SpoolWeightRecord,
  sawUsed,
  spoolLeft,
  viewOnActiveTool,
  workOutLegs,
} from '@plastic-barrel/core';

const TAP = 'spool-weights';

/** How long after a print, or after a spool left a printer, Spoolman may still count its last use. */
const LAST_REPORT_MS = 60_000;

export interface SpoolWeightStore {
  all(): Promise<Map<string, SpoolWeightRecord>>;
  put(records: readonly SpoolWeightRecord[]): Promise<void>;
}

export interface SpoolWeightsDeps {
  farm: Pick<FarmRuntime, 'view'>;
  hooks: Pick<
    FarmHooks,
    'printerUpdated' | 'spoolsLoaded' | 'spoolsUnloaded' | 'notificationClosed'
  >;
  store: SpoolWeightStore;
  history: {
    /** The printers each spool ever stood on. */
    printersBySpool(): Promise<Map<string, string[]>>;
    /** The printers each loaded spool sits on now, and those it left after `leftSince`, if given. */
    holders(leftSince?: Date): Promise<Map<string, string[]>>;
  };
  corrections: { list(): Promise<DensityCorrection[]> };
  densities: { densityOf(): Promise<PrinterDensityOf | null> };
  /** The farm's Spoolman as it is, without the corrections worked out here. */
  spoolman: {
    filaments(): Promise<SpoolmanFilament[] | null>;
    spool(spoolId: string): Promise<SpoolmanStockSpool>;
  };
  clock: Clock;
  onError: (error: unknown, tap: string) => void;
}

/** Makes the first record of a spool; without `knownPrinters` whatever used it before is unknown. */
type NewRecord = (
  spool: SpoolmanStockSpool,
  known: { knownPrinters: boolean },
) => SpoolWeightRecord;

/** A list of spools and what was made of it, kept while no record changes. */
interface Weighed {
  list: SpoolmanStockSpool[];
  /** Null while the answer is being worked out. */
  version: number | null;
  answer: Promise<SpoolmanStockSpool[]>;
}

/**
 * Keeps, for every Spoolman spool, what its printers really took from it, and corrects the grams left
 * in Spoolman's lists with it (corrected grams design). It learns of use from the lists themselves,
 * and of the printer a spool is on from the spool history.
 */
export class SpoolWeights {
  readonly #deps: SpoolWeightsDeps;
  /** What the hooks asked for, one after another; it may wait for Spoolman. */
  #events: Promise<void> = Promise.resolve();
  /** Reads and writes of the records, one after another. */
  #records: Promise<unknown> = Promise.resolve();
  #version = 0;
  #weighed: Weighed | null = null;
  /** The last list whose used weights were taken in, and when. */
  #taken: { list: SpoolmanStockSpool[]; at: Date } | null = null;
  /** When each printer was last known to print, and those that print now. */
  readonly #printedAt = new Map<string, Date>();
  readonly #printing = new Set<string>();
  /** The printers seen without a runout, and those in a pause for one. */
  readonly #runout = new Map<string, boolean>();

  constructor(deps: SpoolWeightsDeps) {
    this.#deps = deps;
  }

  start(): void {
    const { hooks } = this.#deps;
    hooks.printerUpdated.tapPromise(TAP, async (view) => this.#seen(view));
    hooks.spoolsUnloaded.tapPromise(TAP, async ({ spoolIds, cause, at }) => {
      // A spool taken to another printer is settled when it leaves that one, and one on an archived
      // printer has gone nowhere.
      if (cause === 'taken' || cause === 'archived') return;
      const dueAt = new Date(at.getTime() + LAST_REPORT_MS);
      for (const id of spoolIds) this.#later(() => this.update(id, (r) => ({ ...r, dueAt })));
    });
    hooks.spoolsLoaded.tapPromise(TAP, async ({ printerId, spoolIds }) => {
      for (const id of spoolIds) this.#later(() => this.#loaded(printerId, id));
    });
    hooks.notificationClosed.tapPromise(TAP, async ({ printerId, closedReason }) => {
      if (closedReason !== 'spool_kept' || printerId == null) return;
      this.#later(async () => {
        const holders = await this.#deps.history.holders();
        for (const [id, printers] of holders) {
          if (!printers.includes(printerId)) continue;
          await this.update(id, (r) => (r.runoutAt === null ? r : { ...r, runoutAt: null }));
        }
      });
    });
  }

  /** Resolves once the work started so far has run. */
  async whenIdle(): Promise<void> {
    await this.#events;
    await this.#records;
  }

  /**
   * Spoolman's spools with `remainingG` corrected for the printers they were on, and Spoolman's own
   * number and the reason beside it. Without the filaments, or when the farm cannot work it out, the
   * list as it is.
   */
  weighed(list: SpoolmanStockSpool[]): Promise<SpoolmanStockSpool[]> {
    const kept = this.#weighed;
    if (kept?.list === list && (kept.version === null || kept.version === this.#version)) {
      return kept.answer;
    }
    const answer = this.#alone(() => this.#weigh(list)).then(
      (spools) => {
        next.version = this.#version;
        return spools;
      },
      (error: unknown) => {
        this.#deps.onError(error, TAP);
        next.version = -1;
        return list;
      },
    );
    const next: Weighed = { list, version: null, answer };
    this.#weighed = next;
    return answer;
  }

  /** Every record that is due to be settled by `now`. */
  async due(now: Date): Promise<SpoolWeightRecord[]> {
    const records = await this.#alone(() => this.#deps.store.all());
    return [...records.values()].filter(
      ({ dueAt }) => dueAt !== null && dueAt.getTime() <= now.getTime(),
    );
  }

  /** Takes in a used weight just read from Spoolman; null when the farm has no record of the spool. */
  async saw(spoolId: string, usedG: number): Promise<SpoolWeightRecord | null> {
    const at = this.#deps.clock.now();
    const mayUse = await this.#mayUse();
    return this.update(spoolId, (record) => sawUsed(record, usedG, { mayUse: mayUse(record), at }));
  }

  /** Changes a spool's record and answers it; null when the farm has none. */
  async update(
    spoolId: string,
    change: (record: SpoolWeightRecord) => SpoolWeightRecord,
  ): Promise<SpoolWeightRecord | null> {
    return this.#alone(async () => {
      const record = (await this.#deps.store.all()).get(spoolId);
      if (record === undefined) return null;
      const changed = change(record);
      if (changed !== record) await this.#put([changed]);
      return changed;
    });
  }

  #alone<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#records.then(work);
    this.#records = next.catch(() => undefined);
    return next;
  }

  #later(work: () => Promise<unknown>): void {
    this.#events = this.#events
      .then(work)
      .then(() => undefined)
      .catch((error: unknown) => this.#deps.onError(error, TAP));
  }

  async #put(records: SpoolWeightRecord[]): Promise<void> {
    if (records.length === 0) return;
    await this.#deps.store.put(records);
    this.#version++;
  }

  #seen(view: PrinterView): void {
    // Until the printer is heard from, its snapshot is empty and says nothing of a pause.
    if (view.state === 'offline') return;
    const { job } = view.snapshot;
    const now = printing(view);
    if (now || this.#printing.has(view.id)) this.#printedAt.set(view.id, this.#deps.clock.now());
    if (now) this.#printing.add(view.id);
    else this.#printing.delete(view.id);
    const runout =
      job.state === 'paused' && (view.pauseCause ?? job.pauseCause ?? null) === 'runout';
    const before = this.#runout.get(view.id);
    this.#runout.set(view.id, runout);
    // Only the spool on the printer when the pause begins ran out: a new one goes on while the print
    // is still paused. A pause already there when the farm starts names nobody.
    if (!runout || before !== false) return;
    const spool = viewOnActiveTool(view).spool;
    if (spool?.source !== 'spoolman' || spool.id === null || spool.filamentId === null) return;
    const spoolId = spool.id;
    const runoutAt = this.#deps.clock.now();
    this.#later(() => this.update(spoolId, (record) => ({ ...record, runoutAt })));
  }

  /**
   * A spool went on a printer: its use so far counts for the printers before, and from its weight in
   * Spoolman now it counts for this one. While Spoolman is silent the weight last seen stands, as a
   * spool on the shelf is not used.
   */
  async #loaded(printerId: string, spoolId: string): Promise<void> {
    const { spoolman, clock, store } = this.#deps;
    const before = (await this.#alone(() => store.all())).get(spoolId);
    const read = await spoolman.spool(spoolId).catch(() => null);
    const filaments = await spoolman.filaments().catch(() => null);
    await this.#alone(async () => {
      const at = clock.now();
      const stored = (await store.all()).get(spoolId);
      let record = stored;
      // A list that came in meanwhile is newer than this read.
      const isNewer = stored?.seenUsedG === before?.seenUsedG;
      if (read !== null && isNewer && (stored === undefined || !sameSpool(stored, read))) {
        if (filaments === null) return;
        // Nobody saw it before, so nobody knows where it was used.
        record = (await this.#news(filaments, at))(read, { knownPrinters: false });
      } else if (read !== null && isNewer && record !== undefined) {
        const mayUse = await this.#mayUse();
        // This read waited for a write under way, so one that does not show in it never arrived.
        record = { ...sawUsed(record, read.usedG, { mayUse: mayUse(record), at }), write: null };
      }
      if (record === undefined) return;
      const settled = closeLeg(record, record.seenUsedG, at);
      await this.#put([{ ...settled, printerId, dueAt: null, runoutAt: null }]);
    });
  }

  async #weigh(list: SpoolmanStockSpool[]): Promise<SpoolmanStockSpool[]> {
    const { store, spoolman, densities, clock, farm } = this.#deps;
    const filaments = await spoolman.filaments();
    if (filaments === null) return list;
    const densityOf = await densities.densityOf();
    const records = await store.all();
    const at = clock.now();
    const isNew = this.#taken?.list !== list;
    const mayUse = isNew ? await this.#mayUse() : null;
    let create: NewRecord | null = null;
    const changed: SpoolWeightRecord[] = [];
    const out: SpoolmanStockSpool[] = [];
    for (const spool of list) {
      const stored = records.get(spool.id);
      let record: SpoolWeightRecord;
      if (stored === undefined || !sameSpool(stored, spool)) {
        create ??= await this.#news(filaments, at);
        // The history of an id tells of the spool that had it before, not of this one.
        record = create(spool, { knownPrinters: stored === undefined });
      } else {
        record =
          mayUse === null ? stored : sawUsed(stored, spool.usedG, { mayUse: mayUse(stored), at });
        const density = densityIn(filaments, spool.filamentId);
        // Someone changed the filament's density: what was counted before keeps the old one.
        if (density !== record.density) {
          record = { ...closeLeg(record, record.seenUsedG, at), density };
        }
      }
      if (densityOf !== null) record = workOutLegs(record, spool.filamentId, densityOf);
      if (record !== stored) changed.push(record);
      const { filamentId, remainingG, wholeG = null } = spool;
      const left = spoolLeft(record, { filamentId, wholeG, remainingG }, densityOf);
      const printer =
        left.correction?.printerId == null ? null : farm.view(left.correction.printerId);
      out.push({
        ...spool,
        remainingG: left.leftG,
        spoolmanG: remainingG,
        correction:
          left.correction === null
            ? null
            : printer === null || left.correction.share === null
              ? { printerId: null, printerName: null, share: null }
              : {
                  printerId: printer.id,
                  printerName: printer.name,
                  share: Math.round(left.correction.share * 10_000) / 10_000,
                },
      });
    }
    await this.#put(changed);
    if (isNew) this.#taken = { list, at };
    return out;
  }

  /**
   * Whether a rise of a spool's used weight since the last look can be use: anything while its printer
   * prints, printed lately or cannot be seen; a little on a printer that prints nothing, where filament
   * is loaded; nothing on the shelf, or once the farm began to write the spool's weight. A spool that
   * left a printer counts as on it for as long as Spoolman may still hear of its use. Until the farm has
   * looked once since it started it does not know what printed, and takes a rise on a printer as use.
   */
  async #mayUse(): Promise<(record: SpoolWeightRecord) => 'any' | 'little' | 'none'> {
    const since = this.#taken?.at.getTime();
    const { clock, history } = this.#deps;
    const leftSince = new Date((since ?? clock.now().getTime()) - LAST_REPORT_MS);
    const [holders, lately] = await Promise.all([history.holders(), history.holders(leftSince)]);
    return ({ spoolId, dueAt, write }) => {
      if (write !== null && !holders.has(spoolId)) return 'none';
      const on = lately.get(spoolId) ?? [];
      if (since === undefined) return on.length > 0 || dueAt !== null ? 'any' : 'none';
      if (on.length === 0) return 'none';
      const used = on.some((printerId) => {
        const view = this.#deps.farm.view(printerId);
        if (view === null || view.state === 'offline' || printing(view)) return true;
        const printedAt = this.#printedAt.get(printerId)?.getTime();
        return printedAt !== undefined && printedAt >= since - LAST_REPORT_MS;
      });
      return used ? 'any' : 'little';
    };
  }

  /**
   * Makes the first record of a spool: its use so far counts from 0 for the only printer the history
   * names, at the density of the time it was used. With several printers or none, or a density nobody
   * can tell, it is taken as Spoolman has it.
   */
  async #news(filaments: SpoolmanFilament[], at: Date): Promise<NewRecord> {
    const { history, corrections } = this.#deps;
    const [stood, holders, written] = await Promise.all([
      history.printersBySpool(),
      history.holders(),
      corrections.list(),
    ]);
    return (spool, { knownPrinters }) => {
      const density = densityIn(filaments, spool.filamentId);
      const printers = knownPrinters ? (stood.get(spool.id) ?? []) : [];
      const only = printers.length === 1 ? (printers[0] ?? null) : null;
      const atUse = densityAtUse(spool, density, written);
      const record: SpoolWeightRecord = {
        spoolId: spool.id,
        registeredAt: spool.registeredAt,
        seenUsedG: spool.usedG,
        density: atUse,
        printerId: only,
        pointUsedG: 0,
        realG: 0,
        legs: [],
        realFrom: [],
        pointAt: at,
        notPrintedG: 0,
        runoutAt: null,
        dueAt: null,
        write: null,
      };
      const now = only ?? holders.get(spool.id)?.[0] ?? null;
      if (atUse === density && now === only) return record;
      return { ...closeLeg(record, spool.usedG, at), density, printerId: now };
    };
  }
}

function printing({ snapshot }: PrinterView): boolean {
  return snapshot.job.state === 'printing' || snapshot.job.state === 'paused';
}

function densityIn(filaments: readonly SpoolmanFilament[], filamentId: string): number | null {
  return filaments.find((filament) => filament.id === filamentId)?.density ?? null;
}

/** Whether a record is about this spool, not another Spoolman's with the same id. */
export function sameSpool(
  record: Pick<SpoolWeightRecord, 'registeredAt'>,
  spool: Pick<SpoolmanStockSpool, 'registeredAt'>,
): boolean {
  return (record.registeredAt?.getTime() ?? null) === (spool.registeredAt?.getTime() ?? null);
}
