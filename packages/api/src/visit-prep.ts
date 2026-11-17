import {
  type Clock,
  type FarmAction,
  type FarmHooks,
  LIGHT_OFF_AFTER_S,
  type OnMyWay,
  type OnMyWayChange,
  PREP_IDLE_END_S,
  type PrinterLightLease,
  type PrinterView,
  prepPrinters,
  type Scheduler,
} from '@plastic-barrel/core';
import type { HeaterAction } from '@plastic-barrel/db';
import type { PrepHeat } from './dispatcher.ts';

const TAP = 'visit-prep';
/** How often the visit's light leases are renewed; the engine ends one after 45 s without. */
const RENEW_MS = 20_000;
/** How far back a restart looks for nozzles the farm heated and has not taken back. */
const RESTORE_HEATS_MS = 24 * 3_600_000;

export interface VisitPreparationDeps {
  clock: Clock;
  hooks: Pick<FarmHooks, 'onMyWayChanged' | 'actionRecorded' | 'printerUpdated'>;
  schedule: Scheduler;
  locations: () => string[];
  /** The printers of a location as they are now. */
  views: (locationId: string) => PrinterView[];
  view: (printerId: string) => PrinterView | null;
  onMyWay: (locationId: string) => OnMyWay | null;
  /** The print blocks in force, which the visit's call leaves printers out by. */
  blocks: () => Record<string, { until: Date | null }>;
  /** The lights; null on a farm without them. */
  lights: { openPrinterLease: (request: LeaseRequest) => PrinterLightLease } | null;
  /** Writes to the nozzle (`MoonrakerDispatcher`). */
  heat: {
    setNozzle(printerId: string, heater: string, targetC: number): Promise<PrepHeat>;
    takeNozzleBack(heat: PrepHeat, spoolReplaced: boolean): Promise<'set' | 'left' | 'later'>;
  };
  /** The nozzle the farm would heat on this printer now, and to what (`nozzleHeat`); null for none. */
  heatOf: (view: PrinterView) => Promise<{ heater: string; targetC: number } | null>;
  /** Whether `visitNozzleHeat` is on for the printer. */
  nozzleHeatOn: (printerId: string) => boolean;
  /** Whether `visitLights` is on for the person, or for the farm when nobody is known. */
  lightsOn: (userId: string | null) => Promise<boolean>;
  /** The visit heats not taken back since then (`HeaterActionRepository.prepHeats`). */
  prepHeats: (since: Date) => Promise<HeaterAction[]>;
  /** The location's actions since `from`. */
  actionsSince: (locationId: string, from: Date) => Promise<FarmAction[]>;
  onError: (error: unknown) => void;
}

interface LeaseRequest {
  printerId: string;
  purpose: string;
  auto: boolean;
}

/** One location's preparation for the person on the way (preparation spec). */
interface Prep {
  locationId: string;
  /** The person it is for; null for a clear from a printer's screen. */
  userId: string | null;
  /** Whether "I'm going" is in force for it. */
  going: boolean;
  /** The last action at the location since it began; null before the first. */
  actedAt: Date | null;
  /** `visitLights` of the person, as last read. */
  auto: boolean;
  /** The light leases, by printer, of the printers in the visit and of those just done. */
  leases: Map<string, PrinterLightLease>;
  /** Printers whose light goes off soon, with the cancel of that. */
  leaving: Map<string, () => void>;
  /** When each printer's work was done during the preparation. */
  done: Map<string, Date>;
  /** The nozzles the farm heated, by printer. */
  heats: Map<string, PrepHeat>;
  /** The pause cause each printer's heat was last worked out for, so a new cause tries again. */
  heatTried: Map<string, string | null>;
  cancelIdle: (() => void) | null;
  cancelRenew: (() => void) | null;
}

/**
 * Gets the farm ready for a person on the way (preparation spec, plan Task 8.4): once someone
 * answers "I'm going" or does the first thing of a visit, it lights the printers that wait for a
 * person and heats the paused nozzles that need it. Each printer leaves once its work is done, its
 * light two minutes later; the rest ends ten minutes after the last action, or at once when the
 * answer is taken back or runs out before anyone acted. Then the farm takes back the heat it set,
 * as the dispatcher's safety rules allow. A takeover carries it on for the new person.
 */
export class VisitPreparation {
  readonly #deps: VisitPreparationDeps;
  readonly #preps = new Map<string, Prep>();
  /** Everything runs one after the other, so a burst of snapshots never doubles a write. */
  #queue: Promise<void> = Promise.resolve();
  /** Locations with a look at their printers already queued. */
  readonly #looking = new Set<string>();
  #stopped = false;

  constructor(deps: VisitPreparationDeps) {
    this.#deps = deps;
    deps.hooks.onMyWayChanged.tapPromise(TAP, async (change) => {
      this.#run(() => this.#wayChanged(change));
    });
    deps.hooks.actionRecorded.tapPromise(TAP, async (action) => {
      this.#run(() => this.#acted(action));
    });
    deps.hooks.printerUpdated.tapPromise(TAP, async (view) => {
      const locationId = view.location.id;
      if (!this.#preps.has(locationId) || this.#looking.has(locationId)) return;
      this.#looking.add(locationId);
      this.#run(async () => {
        this.#looking.delete(locationId);
        const prep = this.#preps.get(locationId);
        if (prep !== undefined) await this.#look(prep);
      });
    });
  }

  /**
   * After a restart: preparations go on where an answer is in force or someone acted within the
   * last ten minutes, and every nozzle the farm heated that none of them holds is taken back.
   */
  async restore(): Promise<void> {
    await this.#serial(async () => {
      const now = this.#deps.clock.now();
      for (const locationId of this.#deps.locations()) {
        const way = this.#deps.onMyWay(locationId);
        const recent = await this.#deps.actionsSince(
          locationId,
          new Date(now.getTime() - PREP_IDLE_END_S * 1000),
        );
        const last = recent.at(-1) ?? null;
        if (way !== null && (way.kind ?? 'going') === 'going') {
          await this.#begin(locationId, way.userId, true, last?.at ?? null, false);
        } else if (last !== null) {
          await this.#begin(locationId, last.userId, false, last.at, false);
        }
      }
      for (const row of await this.#deps.prepHeats(new Date(now.getTime() - RESTORE_HEATS_MS))) {
        if (row.printerId === null) continue;
        const heat: PrepHeat = {
          printerId: row.printerId,
          heater: row.heater,
          setC: row.setC,
          foundC: row.foundC,
          setAt: row.setAt,
        };
        const locationId = this.#deps.view(row.printerId)?.location.id ?? null;
        const prep = locationId === null ? undefined : this.#preps.get(locationId);
        if (prep !== undefined) prep.heats.set(row.printerId, heat);
        else await this.#takeBack(heat, false);
      }
      for (const prep of this.#preps.values()) await this.#look(prep);
    });
  }

  /** Stops following; leases end by themselves, heat already set stays for the next start. */
  async stop(): Promise<void> {
    this.#stopped = true;
    await this.#queue;
    for (const prep of this.#preps.values()) {
      prep.cancelIdle?.();
      prep.cancelRenew?.();
      for (const cancel of prep.leaving.values()) cancel();
    }
  }

  /** Resolves once everything the hooks queued so far has run. */
  async idle(): Promise<void> {
    await this.#queue;
  }

  /** The target the farm heats a printer's nozzle to for a visit now; null when it heats none. */
  heating(printerId: string): number | null {
    for (const prep of this.#preps.values()) {
      const heat = prep.heats.get(printerId);
      if (heat !== undefined) return heat.setC;
    }
    return null;
  }

  #run(task: () => Promise<void>): void {
    void this.#serial(task).catch((error: unknown) => this.#deps.onError(error));
  }

  #serial(task: () => Promise<void>): Promise<void> {
    const run = this.#queue.then(() => (this.#stopped ? undefined : task()));
    this.#queue = run.catch(() => {});
    return run;
  }

  async #wayChanged(change: OnMyWayChange): Promise<void> {
    const way = change.onMyWay;
    const prep = this.#preps.get(change.locationId);
    if (way !== null && (way.kind ?? 'going') === 'going') {
      if (prep === undefined) {
        await this.#begin(change.locationId, way.userId, true, null);
        return;
      }
      prep.going = true;
      if (prep.userId !== way.userId) {
        prep.userId = way.userId;
        prep.auto = await this.#deps.lightsOn(way.userId);
        for (const lease of prep.leases.values()) lease.renew(prep.auto);
      }
      return;
    }
    if (prep === undefined) return;
    prep.going = false;
    // A visit began: the work goes on, and the rest ends ten minutes after the last action.
    if (change.ended?.reason === 'visit') {
      prep.actedAt ??= this.#deps.clock.now();
      this.#idleFrom(prep);
      return;
    }
    // Taken back, run out or turned into "the next one" before anyone acted: nobody comes.
    if (prep.actedAt === null) await this.#end(prep);
  }

  async #acted(action: FarmAction): Promise<void> {
    let prep = this.#preps.get(action.locationId);
    if (prep === undefined) {
      // The first thing of a visit by someone who did not answer (preparation spec 1).
      if (action.kind === 'spool_replaced') return;
      prep = await this.#begin(action.locationId, action.userId, false, null);
    }
    prep.actedAt = action.at;
    this.#idleFrom(prep);
    if (action.printerId === null) return;
    prep.done.set(action.printerId, action.at);
    const heat = prep.heats.get(action.printerId);
    // From "spool replaced" on, the heat is the person's (P4.3).
    if (action.kind === 'spool_replaced' && heat !== undefined) {
      prep.heats.delete(action.printerId);
      await this.#takeBack(heat, true);
    }
    await this.#look(prep);
  }

  /** Starts a preparation; `look` false leaves the printers to the caller, as a restart does. */
  async #begin(
    locationId: string,
    userId: string | null,
    going: boolean,
    actedAt: Date | null,
    look = true,
  ): Promise<Prep> {
    const prep: Prep = {
      locationId,
      userId,
      going,
      actedAt,
      auto: await this.#deps.lightsOn(userId),
      leases: new Map(),
      leaving: new Map(),
      done: new Map(),
      heats: new Map(),
      heatTried: new Map(),
      cancelIdle: null,
      cancelRenew: null,
    };
    this.#preps.set(locationId, prep);
    if (actedAt !== null) this.#idleFrom(prep);
    this.#renewLater(prep);
    if (look) await this.#look(prep);
    return prep;
  }

  /** Lets printers join and leave by what they wait for now. */
  async #look(prep: Prep): Promise<void> {
    if (this.#preps.get(prep.locationId) !== prep) return;
    const views = this.#deps.views(prep.locationId);
    const now = this.#deps.clock.now();
    const wanted = prepPrinters(views, now, { blocks: this.#deps.blocks() }).filter((id) => {
      const doneAt = prep.done.get(id);
      if (doneAt === undefined) return true;
      // Work done, unless the printer began to wait again after it.
      const since = views.find((view) => view.id === id)?.waitingSince ?? null;
      return since !== null && since.getTime() > doneAt.getTime();
    });
    for (const id of [...prep.leases.keys()]) {
      if (!wanted.includes(id) && !prep.leaving.has(id)) this.#leave(prep, id);
    }
    for (const id of wanted) {
      prep.leaving.get(id)?.();
      prep.leaving.delete(id);
      if (!prep.leases.has(id) && this.#deps.lights !== null) {
        prep.leases.set(
          id,
          this.#deps.lights.openPrinterLease({ printerId: id, purpose: 'visit', auto: prep.auto }),
        );
      }
      const view = views.find((candidate) => candidate.id === id);
      if (view !== undefined) await this.#heat(prep, view);
    }
  }

  /** Heats the printer's nozzle once for its pause, when the switch is on and the rules allow it. */
  async #heat(prep: Prep, view: PrinterView): Promise<void> {
    if (prep.heats.has(view.id) || !this.#deps.nozzleHeatOn(view.id)) return;
    const cause = view.pauseCause ?? null;
    if (prep.heatTried.has(view.id) && prep.heatTried.get(view.id) === cause) return;
    prep.heatTried.set(view.id, cause);
    const wanted = await this.#deps.heatOf(view);
    if (wanted === null) return;
    try {
      prep.heats.set(
        view.id,
        await this.#deps.heat.setNozzle(view.id, wanted.heater, wanted.targetC),
      );
    } catch (error) {
      this.#deps.onError(error);
    }
  }

  /** The printer's work is done: its light goes off two minutes later. */
  #leave(prep: Prep, printerId: string): void {
    const cancel = this.#deps.schedule.after(LIGHT_OFF_AFTER_S * 1000, () => {
      this.#run(async () => {
        if (!prep.leaving.has(printerId)) return;
        prep.leaving.delete(printerId);
        prep.leases.get(printerId)?.release();
        prep.leases.delete(printerId);
      });
    });
    prep.leaving.set(printerId, cancel);
  }

  /** Ends the preparation ten minutes after the last action. */
  #idleFrom(prep: Prep): void {
    prep.cancelIdle?.();
    const actedAt = prep.actedAt ?? this.#deps.clock.now();
    const leftMs = actedAt.getTime() + PREP_IDLE_END_S * 1000 - this.#deps.clock.now().getTime();
    prep.cancelIdle = this.#deps.schedule.after(Math.max(0, leftMs), () => {
      this.#run(async () => {
        // An answer in force holds it: "I'm going" again after the last action.
        if (this.#preps.get(prep.locationId) === prep && !prep.going) await this.#end(prep);
      });
    });
  }

  #renewLater(prep: Prep): void {
    prep.cancelRenew = this.#deps.schedule.after(RENEW_MS, () => {
      if (this.#preps.get(prep.locationId) !== prep) return;
      for (const lease of prep.leases.values()) lease.renew(prep.auto);
      this.#renewLater(prep);
    });
  }

  /** Ends the preparation: every light goes back and the heat is taken back where it may be. */
  async #end(prep: Prep): Promise<void> {
    if (this.#preps.get(prep.locationId) !== prep) return;
    this.#preps.delete(prep.locationId);
    prep.cancelIdle?.();
    prep.cancelRenew?.();
    for (const cancel of prep.leaving.values()) cancel();
    for (const lease of prep.leases.values()) lease.release();
    for (const heat of prep.heats.values()) await this.#takeBack(heat, false);
  }

  async #takeBack(heat: PrepHeat, spoolReplaced: boolean): Promise<void> {
    try {
      await this.#deps.heat.takeNozzleBack(heat, spoolReplaced);
    } catch (error) {
      this.#deps.onError(error);
    }
  }
}
