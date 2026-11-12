import {
  type Clock,
  type EngineValues,
  effectiveSettings,
  type FarmHooks,
  type FarmRuntime,
  type FreeMark,
  markFree,
  type Presence,
  type PrinterView,
  pausedForSpool,
  printRuns,
  type SchedulerInput,
  type SchedulerPrinter,
  type SchedulerPrinterState,
  type SchedulerQueue,
  type Settings,
  type Span,
  type VisitValues,
  valuesInForce,
  waitingReadyAt,
  waitsForPerson,
  windowsOf,
  zoneOf,
} from '@plastic-barrel/core';
import type { AccountRepository, QueueRepository, ScheduleRepository } from '@plastic-barrel/db';
import { presenceAndFreeAt, WORKED_WITHIN_MS } from './presence.ts';
import type { SettingsService } from './settings.ts';

const TAP = 'scheduler-input';
const HOUR_MS = 3_600_000;
/** How far ahead presence is expanded (the same 48 hours `GET /api/presence` shows by default). */
const PRESENCE_SPAN_MS = 48 * HOUR_MS;
/**
 * How far back the stored presence reaches for the reminders: a person's shift that ended within
 * their tolerance (at most four hours, `visitToleranceMin`) still counts as on shift.
 */
const PRESENCE_LOOKBACK_MS = 24 * HOUR_MS;
/** The stored presence window slides forward at least this often, even when nothing changed. */
const MAX_AGE_MS = 15 * 60_000;

/** What takes a database read: presence, the people on it and the farm settings. */
interface Stored {
  builtAt: Date;
  /** The locations the presence was read for; a new one makes it stale. */
  locationIds: string[];
  presence: Presence[];
  /** The same stretches and those that ended up to a day before `builtAt`: for the reminders. */
  recentPresence: Presence[];
  /** The free time people said they have (scheduler spec 17.4); only the engine's input reads it. */
  free: FreeMark[];
  people: SchedulerInput['people'];
  farm: Settings;
  /** The queues and the printers that serve them; a queue change drops them. */
  queues: SchedulerQueue[];
}

/** Visit values in seconds, from a person's or the farm's settings. */
function valuesOf(settings: Settings): EngineValues {
  return {
    intervalS: settings.visitIntervalMin * 60,
    toleranceS: settings.visitToleranceMin * 60,
    idleAllowance: settings.visitIdleAllowance,
    clearMinS: settings.clearMinS,
    clearMaxS: settings.clearMaxS,
    spoolChangeMaxS: settings.spoolChangeMaxS,
  };
}

/**
 * The scheduler's view of a printer's state (scheduler spec 3.2). A manual printer that prints or
 * has paused still ends and needs a person, so it counts as busy; the queue leaves it alone either
 * way. A running bed measurement (`measuring`) has no field in the printer view yet.
 */
export function stateOf(view: PrinterView, now: Date): SchedulerPrinterState {
  if (view.mode === 'out_of_service') return { kind: 'unavailable', reason: 'out_of_service' };
  const busy = (paused: boolean): SchedulerPrinterState => ({
    kind: 'busy',
    endsAt: view.endsAt ?? new Date(Number.NaN),
    plateId: null,
    parts: [],
    paused,
    needsSpool: paused && pausedForSpool(view),
  });
  /** The printer sits out, and a plate to clear or a check needs a person since then. */
  const waits = (reason: 'manual' | 'needs_check' | 'not_cleared'): SchedulerPrinterState => ({
    kind: 'unavailable',
    reason,
    readyAt: waitingReadyAt(view, now),
  });
  const printing = printRuns(view);
  if (view.mode === 'manual') {
    if (printing) return busy(false);
    if (view.state === 'paused') return busy(true);
    return waitsForPerson(view) ? waits('manual') : { kind: 'unavailable', reason: 'manual' };
  }
  if (view.state === 'offline') return { kind: 'unavailable', reason: 'offline' };
  if (view.needsCheck !== null) return waits('needs_check');
  if (printing) return busy(false);
  switch (view.state) {
    case 'paused':
      return busy(true);
    case 'awaiting_clear':
      return waits('not_cleared');
    case 'heating':
      return { kind: 'unavailable', reason: 'heating_by_hand' };
    case 'error':
      return { kind: 'unavailable', reason: 'error' };
    default:
      return { kind: 'ready' };
  }
}

/**
 * Builds the scheduler's input (scheduler spec 2.1) from the farm. Printers come from the farm's
 * views on every call. What takes a database read (presence, people and the settings values) is
 * kept until presence or a setting changes, or a quarter of an hour has passed, so a printer
 * update does not query the database (M11).
 *
 * Queues come from the database with the other stored inputs; a queue change drops them. Still
 * empty: plates and orders (they come with M2), power sources and holds, print
 * blocks and `avoidRunoutsOn`. A printer's pre-heat, mesh and swap values are the farm's, not yet
 * its own.
 */
export class SchedulerInputs {
  readonly #deps: {
    farm: FarmRuntime;
    clock: Clock;
    settings: SettingsService;
    schedules: ScheduleRepository;
    accounts: AccountRepository;
    queues: QueueRepository;
  };
  #stored: Promise<Stored> | null = null;
  /** Counts changes, so a read that started before one is not kept. */
  #generation = 0;
  readonly #listeners = new Set<() => void>();
  readonly #stopSettings: () => void;

  constructor(deps: {
    farm: FarmRuntime;
    hooks: FarmHooks;
    clock: Clock;
    settings: SettingsService;
    schedules: ScheduleRepository;
    accounts: AccountRepository;
    queues: QueueRepository;
  }) {
    this.#deps = deps;
    deps.hooks.presenceChanged.tapPromise(TAP, async () => this.#changed());
    deps.hooks.queueChanged.tapPromise(TAP, async () => this.#changed());
    this.#stopSettings = deps.settings.onChange(() => this.#changed());
  }

  /** Stops listening to settings changes. */
  close(): void {
    this.#stopSettings();
  }

  /**
   * Calls `listener` after presence or a setting changed and the stored inputs were dropped, so
   * the next `build` reads them again; returns a function that stops it.
   */
  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #changed(): void {
    this.#generation += 1;
    this.#stored = null;
    for (const listener of this.#listeners) listener();
  }

  async #read(now: Date): Promise<Stored> {
    const locationIds = this.#deps.farm.locations().map((location) => location.id);
    if (this.#stored !== null) {
      const stored = await this.#stored;
      const age = now.getTime() - stored.builtAt.getTime();
      if (age >= 0 && age < MAX_AGE_MS && stored.locationIds.join() === locationIds.join()) {
        return stored;
      }
    }
    const generation = this.#generation;
    const reading = this.#load(now, locationIds);
    // A change made while this read was on its way makes it stale: answer it, but do not keep it.
    if (generation === this.#generation) this.#stored = reading;
    try {
      return await reading;
    } catch (error) {
      if (this.#stored === reading) this.#stored = null;
      throw error;
    }
  }

  async #load(now: Date, locationIds: string[]): Promise<Stored> {
    const { farm: runtime, settings, schedules, accounts, clock, queues } = this.#deps;
    await schedules.pruneChanges(new Date(now.getTime() - WORKED_WITHIN_MS));
    const farm = effectiveSettings(await settings.farm(), {});
    const presence: Presence[] = [];
    const recentPresence: Presence[] = [];
    const free: FreeMark[] = [];
    const names = new Map<string, string>();
    for (const location of runtime.locations().filter((l) => locationIds.includes(l.id))) {
      const { stretches, free: marks } = await presenceAndFreeAt(
        { accounts, schedules, settings, clock },
        location,
        new Date(now.getTime() - PRESENCE_LOOKBACK_MS),
        new Date(now.getTime() + PRESENCE_SPAN_MS),
      );
      free.push(...marks);
      for (const stretch of stretches) {
        const one = {
          locationId: location.id,
          userId: stretch.userId,
          from: stretch.from,
          to: stretch.to,
        };
        recentPresence.push(one);
        if (stretch.to <= now) continue;
        presence.push(one);
        if (stretch.userId !== null && stretch.username !== null) {
          names.set(stretch.userId, stretch.username);
        }
      }
    }
    const people: SchedulerInput['people'] = {};
    for (const [userId, name] of names) {
      people[userId] = { name, ...valuesOf(await settings.effective(userId)) };
    }
    return {
      builtAt: now,
      locationIds,
      presence,
      recentPresence,
      free,
      people,
      farm,
      queues: await queues.schedulerQueues(),
    };
  }

  /**
   * Presence at every location for the reminders: the stretches from now on and those that ended
   * up to a day ago, so a person whose shift ended within their tolerance is still found. A
   * location without presence data has none (H5); the staffed hours are stretches of nobody.
   */
  async recentPresence(): Promise<Presence[]> {
    return (await this.#read(this.#deps.clock.now())).recentPresence;
  }

  /**
   * What the next visit of a location knows of presence (ADR 0017): the stretches from
   * `now` on as windows, null without presence data, and the values of the people on shift at
   * `now`, the farm's when nobody is.
   */
  async presenceFor(
    locationId: string,
    now: Date,
  ): Promise<{ windows: Span[] | null; inForce: VisitValues }> {
    const { presence: stored, people, farm } = await this.#read(now);
    const presence = stored.filter((p) => p.locationId === locationId && p.to > now);
    return {
      windows: presence.length === 0 ? null : windowsOf(presence),
      inForce: valuesInForce({ presence, farmValues: valuesOf(farm), people }, now),
    };
  }

  /** The input as of now. */
  async build(): Promise<SchedulerInput> {
    const { farm: runtime, clock } = this.#deps;
    const now = clock.now();
    const stored = await this.#read(now);
    const { farm } = stored;
    const zones: Record<string, string> = {};
    const lastVisitAt: Record<string, Date | null> = {};
    for (const location of runtime.locations()) {
      zones[location.id] = zoneOf(location, farm.timeZone);
      lastVisitAt[location.id] = runtime.lastVisitAt(location.id);
    }
    const views = runtime.views();
    // A printer archived since the queues were read no longer serves any of them.
    const active = new Set(views.map((view) => view.id));
    const queues = stored.queues.map((queue) => ({
      ...queue,
      printerIds: queue.printerIds.filter((printerId) => active.has(printerId)),
    }));
    const printers: SchedulerPrinter[] = views.map((view) => ({
      id: view.id,
      name: view.name,
      locationId: view.location.id,
      placeId: view.place?.id ?? null,
      tags: view.tags,
      profileId: view.profileId,
      queueIds: queues
        .filter((queue) => queue.printerIds.includes(view.id))
        .map((queue) => queue.id),
      power: view.power === null ? null : { sourceId: view.power.sourceId, cost: view.power.cost },
      preheatS: farm.preheatMin * 60,
      startMeshS: farm.startMeshMin * 60,
      coolingS: view.coolingS,
      spool: null,
      state: stateOf(view, now),
      settings: {
        swapThresholdS: farm.swapThresholdMin * 60,
        swapStrategy: farm.swapStrategy,
        reservationMinSavingS: farm.reservationMinSavingMin * 60,
      },
      measurement: null,
    }));
    return {
      now,
      printers,
      plates: [],
      queues,
      orders: [],
      spareSpools: [],
      powerSources: [],
      powerHolds: [],
      // Free time splits the stretches but makes the same windows, so the visits do not change.
      presence: markFree(stored.presence, stored.free),
      people: stored.people,
      farmValues: valuesOf(farm),
      lastVisitAt,
      zones,
      farmZone: farm.timeZone,
      blocks: [],
      runoutPolicy: farm.runoutPolicy,
      avoidRunoutsOn: {},
      blockMargin: { share: farm.blockMarginPct / 100, minS: farm.blockMarginMin * 60 },
      fullSpoolG: farm.fullSpoolG,
      deadlineMarginShare: farm.deadlineMarginPct / 100,
    };
  }
}
