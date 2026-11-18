import {
  type CandidatePlates,
  type Clock,
  type EngineValues,
  effectiveSettings,
  estimateEndsAt,
  FARM_TARGET,
  type FarmHooks,
  type FarmRuntime,
  type FreeMark,
  filterSafely,
  localDate,
  markFree,
  type PowerBudget,
  type Presence,
  type PrinterView,
  type PrintRun,
  pausedForSpool,
  printRuns,
  type RunningPrint,
  type RunState,
  type RunVersion,
  resolveSetting,
  type SchedulerInput,
  type SchedulerOrder,
  type SchedulerPrinter,
  type SchedulerPrinterState,
  type SchedulerQueue,
  type SettingContext,
  type SettingKey,
  type Settings,
  type SettingValues,
  type Span,
  settingDefinition,
  type VisitValues,
  valuesInForce,
  waitingReadyAt,
  waitsForPerson,
  windowsOf,
  zoneOf,
} from '@plastic-barrel/core';
import type {
  AccountRepository,
  PlateUploadRepository,
  PowerSourceRepository,
  PrintRunRepository,
  QueueRepository,
  ScheduleRepository,
} from '@plastic-barrel/db';
import type { CatalogInputSource } from './catalog-input.ts';
import { presenceAndFreeAt, WORKED_WITHIN_MS } from './presence.ts';
import type { PrintBlocks } from './print-blocks.ts';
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

/**
 * What takes a database read: presence, the people on it, the farm settings and the values each
 * printer's settings reach.
 */
interface Stored {
  builtAt: Date;
  /** The locations the presence was read for; a new one makes it stale. */
  locationIds: string[];
  presence: Presence[];
  /** The same stretches and those that ended up to a day before `builtAt`: for the reminders. */
  recentPresence: Presence[];
  /** The breaks that cut those stretches (scheduler spec 4.1b), as spans away: for the greeting. */
  recentBreaks: Presence[];
  /** The free time people said they have (scheduler spec 17.4); only the engine's input reads it. */
  free: FreeMark[];
  people: SchedulerInput['people'];
  farm: Settings;
  /** The queues and the printers that serve them; a queue change drops them. */
  queues: SchedulerQueue[];
  /** Days a location avoids runouts on (H31), as local dates, by location id. */
  avoidRunoutsOn: Record<string, string[]>;
  /**
   * The stored values each printer's context reaches, by printer id, with that context as JSON: a
   * printer that moved or got another profile no longer matches and makes the read stale.
   */
  printerValues: Map<string, { context: string; values: SettingValues }>;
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
    visitCostS: settings.visitCostMin * 60,
  };
}

/** A printer's own scheduler values (scheduler spec 12.1, H9): its settings, resolved for it. */
export interface PrinterValues {
  /** How long its bed takes to heat for a print (`preheatMin`). */
  preheatS: number;
  /** How long its own mesh at the start of a print takes (`startMeshMin`). */
  startMeshS: number;
  settings: SchedulerPrinter['settings'];
}

/**
 * The context a printer's settings resolve in (ADR 0013): the printer, its place when it has one,
 * its location and its profile when it has one. A level it does not have is left out. The view
 * carries no model; see `SchedulerInputs` for the two settings a model may hold.
 */
export function settingContextOf(view: PrinterView): SettingContext {
  return {
    printer: view.id,
    ...(view.place === null ? {} : { place: view.place.id }),
    location: view.location.id,
    ...(view.profileId === null ? {} : { profile: view.profileId }),
  };
}

/**
 * A printer's scheduler values in seconds (scheduler spec 12.1a): each setting resolved over the
 * stored values its context reaches, along the levels the setting may be stored at.
 */
export function schedulerSettingsOf(values: SettingValues, context: SettingContext): PrinterValues {
  const resolve = <K extends SettingKey>(key: K) =>
    resolveSetting(settingDefinition(key), values, context).value;
  const seconds = (key: SettingKey & `${string}Min`) => (resolve(key) as number) * 60;
  return {
    preheatS: seconds('preheatMin'),
    startMeshS: seconds('startMeshMin'),
    settings: {
      swapThresholdS: seconds('swapThresholdMin'),
      swapStrategy: resolve('swapStrategy'),
      reservationMinSavingS: seconds('reservationMinSavingMin'),
      runoutIdleMaxS: seconds('runoutIdleMaxMin'),
    },
  };
}

/** A printer's open run and the plate version it prints, when the catalog knows it (M2b spec 11). */
export interface OpenRun {
  run: PrintRun;
  /** Null for an external file, a one-off file, and a version the catalog no longer has. */
  version: RunVersion | null;
  /**
   * For a run of a one-off file, the slicer's print time from the upload's reading (plain printing
   * 5.5): it gives the end while the run uploads or pre-heats. Missing or null otherwise.
   */
  oneOffPrintS?: number | null;
}

/**
 * Run states in which the printer is busy with a start that its view may not show yet: from the
 * moment a start opens its run until the print runs, and while a start is unclear (M2b spec 11.1).
 */
const STARTING: ReadonlySet<RunState> = new Set<RunState>([
  'waiting_for_power',
  'uploading',
  'preheating',
  'starting',
  'unclear',
]);

/**
 * Run states of a start that heats next and has not claimed its power yet: the claim comes once the
 * file is on the printer, or when the slot frees up. Its slot is held all the same (power holds).
 */
const CLAIMS_POWER_NEXT: ReadonlySet<RunState> = new Set<RunState>([
  'waiting_for_power',
  'uploading',
]);

/** What an open run tells about its printer's state. */
interface RunFacts {
  /** The start is under way: the printer is busy, whatever its view shows. */
  starting: boolean;
  /** Null for an external print with no known version. */
  plateId: string | null;
  parts: string[];
  /** When the print ends: estimated before it prints (M2b 11.1, item 2), else the printer's. */
  endsAt: Date;
}

function runFactsOf(open: OpenRun, view: PrinterView, values: PrinterValues, now: Date): RunFacts {
  const starting = STARTING.has(open.run.state);
  let endsAt = view.endsAt ?? new Date(Number.NaN);
  if (starting) {
    const oneOff = open.oneOffPrintS ?? null;
    endsAt =
      open.version !== null
        ? estimateEndsAt(open.run, open.version, values, now)
        : oneOff !== null
          ? estimateEndsAt(open.run, { durationS: oneOff, historyS: null }, values, now)
          : new Date(Number.NaN);
  }
  return {
    starting,
    plateId: open.version?.plateId ?? null,
    parts: Object.keys(open.run.yields),
    endsAt,
  };
}

/**
 * The scheduler's view of a printer's state (scheduler spec 3.2), where every "never heat this
 * printer" rule is decided (I2). A manual printer that prints or has paused still ends and needs a
 * person, so it counts as busy; the queue leaves it alone either way. An open run that has not
 * reached `printing` makes the printer busy with that run (I17), so a start under way is never
 * ready, and its parts count once, through the running work. A finished plate that still cools is
 * `cooling`, with the same ready time as a plate to clear. A running bed measurement (`measuring`)
 * has no field in the printer view yet.
 */
export function stateOf(
  view: PrinterView,
  now: Date,
  run: RunFacts | null = null,
): SchedulerPrinterState {
  if (view.mode === 'out_of_service') return { kind: 'unavailable', reason: 'out_of_service' };
  const busy = (paused: boolean): SchedulerPrinterState => ({
    kind: 'busy',
    endsAt: run?.endsAt ?? view.endsAt ?? new Date(Number.NaN),
    plateId: run?.plateId ?? null,
    parts: run?.parts ?? [],
    paused,
    needsSpool: paused && pausedForSpool(view),
  });
  /** The printer sits out, and a plate to clear or a check needs a person since then. */
  const waits = (
    reason: 'manual' | 'needs_check' | 'not_cleared' | 'cooling',
  ): SchedulerPrinterState => ({
    kind: 'unavailable',
    reason,
    readyAt: waitingReadyAt(view, now),
  });
  const printing = printRuns(view) || run?.starting === true;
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
      return view.coolingUntil !== null && view.coolingUntil > now
        ? waits('cooling')
        : waits('not_cleared');
    case 'heating':
      return { kind: 'unavailable', reason: 'heating_by_hand' };
    case 'error':
      return { kind: 'unavailable', reason: 'error' };
    default:
      return { kind: 'ready' };
  }
}

/** A printer as the engine sees it, from its view, the queues it serves, its values and its run. */
export function printerOf(
  view: PrinterView,
  facts: { queueIds: string[]; values: PrinterValues; open: OpenRun | null },
  now: Date,
): SchedulerPrinter {
  const { values, open } = facts;
  const run = open === null ? null : runFactsOf(open, view, values, now);
  return {
    id: view.id,
    name: view.name,
    locationId: view.location.id,
    placeId: view.place?.id ?? null,
    tags: view.tags,
    profileId: view.profileId,
    queueIds: facts.queueIds,
    power: view.power === null ? null : { sourceId: view.power.sourceId, cost: view.power.cost },
    preheatS: values.preheatS,
    startMeshS: values.startMeshS,
    coolingS: view.coolingS,
    spool: view.spool,
    state: stateOf(view, now, run),
    settings: values.settings,
    measurement: null,
  };
}

/**
 * The slot a one-slot run prints, the filament on it now and, for every order its parts go to,
 * that order's rules for the roles the slot prints. Null for a run of several slots or none. An
 * order's rules come from its demand, so a part the order no longer needs carries none.
 */
function printingSlot(
  run: PrintRun,
  version: RunVersion | null,
  orders: SchedulerOrder[],
): RunningPrint['slot'] {
  const [slot, ...more] = run.slots;
  if (slot === undefined || more.length > 0) return null;
  const changed = run.spoolChanges.filter((change) => change.slot === slot.slot).at(-1);
  const roles: NonNullable<RunningPrint['slot']>['roles'] = [];
  for (const line of run.allocation) {
    if (line.orderId === null) continue;
    const demand = orders
      .find((order) => order.id === line.orderId)
      ?.demand.find((part) => part.partId === line.partId);
    for (const role of version?.roles ?? []) {
      if (role.slot !== slot.slot || role.partId !== line.partId) continue;
      const rule = demand?.roles.find((candidate) => candidate.roleId === role.roleId);
      const known = roles.some(
        (entry) =>
          entry.orderId === line.orderId &&
          entry.partId === line.partId &&
          entry.rule.roleId === role.roleId,
      );
      if (rule !== undefined && !known)
        roles.push({ orderId: line.orderId, partId: line.partId, rule });
    }
  }
  return {
    slot: slot.slot,
    filamentId: changed === undefined ? slot.filamentId : changed.filamentId,
    roles,
  };
}

/** What a printer's open run prints, for the visits and the runout advice (M2b spec 11). */
export function runningPrintOf(
  view: PrinterView,
  open: OpenRun,
  values: PrinterValues,
  orders: SchedulerOrder[],
  now: Date,
): RunningPrint {
  const { run, version } = open;
  const facts = runFactsOf(open, view, values, now);
  const progress = facts.starting ? 0 : view.snapshot.job.progress;
  return {
    printerId: view.id,
    runId: run.id,
    plateId: facts.plateId,
    versionId: run.versionId,
    allocation: run.allocation.flatMap((line) =>
      line.orderId === null || line.batchId === null
        ? []
        : [
            {
              orderId: line.orderId,
              batchId: line.batchId,
              partId: line.partId,
              count: line.count,
            },
          ],
    ),
    yields: { ...run.yields },
    parts: facts.parts,
    endsAt: facts.endsAt,
    filamentRemainingG:
      version === null || progress === null ? null : version.filamentG * (1 - progress),
    slot: printingSlot(run, version, orders),
  };
}

/** The scheduler's whole input at one moment, and what the busy printers print. */
export interface SchedulerSnapshot {
  input: SchedulerInput;
  /** One entry per printer with an open run. */
  running: RunningPrint[];
}

/** What `SchedulerInputs` reads the farm from. */
export interface SchedulerInputsDeps {
  farm: FarmRuntime;
  hooks: FarmHooks;
  clock: Clock;
  settings: SettingsService;
  schedules: ScheduleRepository;
  accounts: AccountRepository;
  queues: QueueRepository;
  /** Plates, orders with their demand, spare spools and plate versions (M2a spec section 7). */
  catalog: Pick<CatalogInputSource, 'build'>;
  runs: Pick<PrintRunRepository, 'openRuns'>;
  /** The one-off files that open runs print, for the slicer's time (plain printing 5.5). */
  uploads: Pick<PlateUploadRepository, 'get'>;
  powerSources: Pick<PowerSourceRepository, 'list'>;
  /** The power the farm's own heat-ups hold (scheduler spec 7.2). */
  power: Pick<PowerBudget, 'holds'>;
  blocks: Pick<PrintBlocks, 'featureOn' | 'open'>;
  /** A `filterCandidates` tap that failed; the input goes on without what it said. */
  onHookError: (error: unknown, tap: string) => void;
}

/**
 * Builds the scheduler's input (scheduler spec 2.1) from the farm, in two sizes:
 *
 * - `snapshot` is everything one decision run reads: printers with their open runs and their own
 *   values, plates and orders, spare spools, power sources and holds, print blocks and presence,
 *   with what the busy printers print. It reads the database on every call.
 * - `visitInput` is what the visits of the farm read: printers from their views with their own
 *   values, presence and the visit values, and no plates, orders, runs, power or blocks. It
 *   answers a printer update without a query (M11).
 *
 * A printer's values are its settings resolved for it (scheduler spec 12.1a), the same values its
 * settings route gives: the swap and reservation values over its location, place and itself, the
 * pre-heat and start mesh times over its model, profile and itself. The view carries no model, so
 * those two come from the farm runtime, which resolves them as the print start does.
 *
 * What both share and takes a database read (presence, people, the farm settings, the queues, the
 * days that avoid runouts and the values each printer's settings reach) is kept until presence, a
 * setting on any level or a queue changes, a printer appears, moves or gets another profile, or a
 * quarter of an hour has passed. Presence reaches 48 hours ahead.
 */
export class SchedulerInputs {
  readonly #deps: SchedulerInputsDeps;
  #stored: Promise<Stored> | null = null;
  /** Counts changes, so a read that started before one is not kept. */
  #generation = 0;
  readonly #listeners = new Set<() => void>();
  readonly #stopSettings: () => void;
  readonly #stopOverrides: () => void;

  constructor(deps: SchedulerInputsDeps) {
    this.#deps = deps;
    deps.hooks.presenceChanged.tapPromise(TAP, async () => this.#changed());
    deps.hooks.queueChanged.tapPromise(TAP, async () => this.#changed());
    this.#stopSettings = deps.settings.onChange(() => this.#changed());
    // A value set on a location, a place, a model, a profile or a printer.
    this.#stopOverrides = deps.settings.onOverridesChange(() => this.#changed());
  }

  /** Stops listening to settings changes, the farm's and every level's. */
  close(): void {
    this.#stopSettings();
    this.#stopOverrides();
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
    const views = this.#deps.farm.views();
    if (this.#stored !== null) {
      const stored = await this.#stored;
      const age = now.getTime() - stored.builtAt.getTime();
      if (
        age >= 0 &&
        age < MAX_AGE_MS &&
        stored.locationIds.join() === locationIds.join() &&
        views.every(
          (view) =>
            stored.printerValues.get(view.id)?.context === JSON.stringify(settingContextOf(view)),
        )
      ) {
        return stored;
      }
    }
    const generation = this.#generation;
    const reading = this.#load(now, locationIds, views);
    // A change made while this read was on its way makes it stale: answer it, but do not keep it.
    if (generation === this.#generation) this.#stored = reading;
    try {
      return await reading;
    } catch (error) {
      if (this.#stored === reading) this.#stored = null;
      throw error;
    }
  }

  async #load(now: Date, locationIds: string[], views: PrinterView[]): Promise<Stored> {
    const { farm: runtime, settings, schedules, accounts, clock, queues } = this.#deps;
    await schedules.pruneChanges(new Date(now.getTime() - WORKED_WITHIN_MS));
    const farm = effectiveSettings(await settings.farm(), {});
    const presence: Presence[] = [];
    const recentPresence: Presence[] = [];
    const recentBreaks: Presence[] = [];
    const free: FreeMark[] = [];
    const names = new Map<string, string>();
    const avoidRunoutsOn: Record<string, string[]> = {};
    for (const location of runtime.locations().filter((l) => locationIds.includes(l.id))) {
      const zone = zoneOf(location, farm.timeZone);
      const exceptions = await schedules.exceptions(
        location.id,
        localDate(new Date(now.getTime() - PRESENCE_LOOKBACK_MS), zone),
        localDate(new Date(now.getTime() + PRESENCE_SPAN_MS), zone),
      );
      avoidRunoutsOn[location.id] = exceptions
        .filter((exception) => exception.userId === null && exception.avoidRunouts)
        .map((exception) => exception.date);
      const {
        stretches,
        breaks,
        free: marks,
      } = await presenceAndFreeAt(
        { accounts, schedules, settings, clock },
        location,
        new Date(now.getTime() - PRESENCE_LOOKBACK_MS),
        new Date(now.getTime() + PRESENCE_SPAN_MS),
      );
      free.push(...marks);
      for (const away of breaks) {
        recentBreaks.push({
          locationId: location.id,
          userId: away.userId,
          from: away.from,
          to: away.to,
        });
      }
      for (const stretch of stretches) {
        const one: Presence = {
          locationId: location.id,
          userId: stretch.userId,
          from: stretch.from,
          to: stretch.to,
          ...(stretch.latestEnd === undefined ? {} : { latestEnd: stretch.latestEnd }),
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
    // One printer after another: a farm has tens of them, and this read runs a few times an hour.
    const printerValues: Stored['printerValues'] = new Map();
    for (const view of views) {
      const context = settingContextOf(view);
      printerValues.set(view.id, {
        context: JSON.stringify(context),
        values: await settings.valuesFor(context),
      });
    }
    return {
      builtAt: now,
      locationIds,
      presence,
      recentPresence,
      recentBreaks,
      free,
      people,
      farm,
      queues: await queues.schedulerQueues(),
      avoidRunoutsOn,
      printerValues,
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
   * The breaks (scheduler spec 4.1b) of the stretches `recentPresence` gives: the spans a person
   * is away and comes back, so a stretch after one is known as the same day's work going on.
   */
  async recentBreaks(): Promise<Presence[]> {
    return (await this.#read(this.#deps.clock.now())).recentBreaks;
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

  /**
   * What the visits of the farm read, as of now: printers from their views with their own values
   * and no runs, presence and the visit values. Plates, orders, spare spools, power and print
   * blocks are empty; `snapshot` has them.
   */
  async visitInput(): Promise<SchedulerInput> {
    const now = this.#deps.clock.now();
    const stored = await this.#read(now);
    const { views, queues, input } = this.#shared(now, stored);
    return {
      ...input,
      printers: views.map((view) =>
        printerOf(
          view,
          {
            queueIds: queueIdsOf(queues, view.id),
            values: this.#valuesOf(view, stored),
            open: null,
          },
          now,
        ),
      ),
    };
  }

  /**
   * The scheduler's whole input as of now (scheduler spec 2.1, M3 plan Task 7.1), and what the
   * busy printers print. A printer's pre-heat and start mesh resolve for its model, profile and
   * itself, its swap values for its location, place and itself (ADR 0013). The demand of an order
   * counts every open run, through the running work (I17); the scheduler's own reservations are
   * not in it, and a printer whose start has opened its run is busy with it. `allowed` holds what
   * the `filterCandidates` hook left, once per call.
   */
  async snapshot(): Promise<SchedulerSnapshot> {
    const { clock, catalog, runs, powerSources, power, blocks } = this.#deps;
    const now = clock.now();
    const [stored, books, openRuns, sources] = await Promise.all([
      this.#read(now),
      catalog.build(),
      runs.openRuns(),
      powerSources.list(),
    ]);
    const { views, queues, input } = this.#shared(now, stored);
    const runByPrinter = new Map(openRuns.map((run) => [run.printerId, run]));
    const oneOffTimes = await this.#oneOffTimes(openRuns);
    const running: RunningPrint[] = [];
    const printers = views.map((view) => {
      const values = this.#valuesOf(view, stored);
      const run = runByPrinter.get(view.id);
      const open: OpenRun | null =
        run === undefined
          ? null
          : {
              run,
              version: run.versionId === null ? null : (books.versions.get(run.versionId) ?? null),
              oneOffPrintS:
                run.uploadId === undefined ? null : (oneOffTimes.get(run.uploadId) ?? null),
            };
      if (open !== null) running.push(runningPrintOf(view, open, values, books.orders, now));
      return printerOf(view, { queueIds: queueIdsOf(queues, view.id), values, open }, now);
    });
    const whole: SchedulerInput = {
      ...input,
      printers,
      plates: books.plates,
      orders: books.orders,
      spareSpools: books.spareSpools,
      powerSources: sources,
      powerHolds: power.holds(
        now,
        openRuns.flatMap((run) =>
          run.printerId !== null && CLAIMS_POWER_NEXT.has(run.state) ? [run.printerId] : [],
        ),
      ),
      blocks: blocks.featureOn() ? blocks.open() : [],
    };
    const allowed = await this.#allowedIn(whole);
    return { input: allowed === null ? whole : { ...whole, allowed }, running };
  }

  /**
   * The plates each printer may consider, as the `filterCandidates` taps leave them out of every
   * plate (H7); null while nothing taps the hook, which allows every plate.
   */
  async #allowedIn(input: SchedulerInput): Promise<CandidatePlates | null> {
    const { hooks, onHookError } = this.#deps;
    if (!hooks.filterCandidates.isUsed()) return null;
    const every = input.plates.map((plate) => plate.id);
    const plates = Object.fromEntries(input.printers.map((printer) => [printer.id, [...every]]));
    return filterSafely(hooks.filterCandidates, plates, { input }, onHookError);
  }

  /**
   * The slicer's print time of each one-off file an open run without a version prints, by upload
   * id; a file without one, or gone, is left out.
   */
  async #oneOffTimes(runs: PrintRun[]): Promise<Map<string, number>> {
    const ids = new Set(
      runs.flatMap((run) =>
        run.versionId === null && run.uploadId !== undefined ? [run.uploadId] : [],
      ),
    );
    const times = new Map<string, number>();
    for (const id of ids) {
      const printS = (await this.#deps.uploads.get(id))?.analysis.printTimeS ?? null;
      if (printS !== null) times.set(id, printS);
    }
    return times;
  }

  /**
   * A printer's own values (scheduler spec 12.1a): its settings resolved over the stored values its
   * context reaches, with the pre-heat and start mesh times the farm runtime resolves for its
   * model, profile and itself. A printer the stored read has no values for takes the farm's.
   */
  #valuesOf(view: PrinterView, stored: Stored): PrinterValues {
    const context = settingContextOf(view);
    const values = stored.printerValues.get(view.id)?.values ?? {
      farm: { [FARM_TARGET]: stored.farm },
    };
    const resolved = schedulerSettingsOf(values, context);
    const own = this.#deps.farm.printerSettings(view.id);
    if (own === null) return resolved;
    return {
      ...resolved,
      preheatS: own.preheatMin.value * 60,
      startMeshS: own.startMeshMin.value * 60,
    };
  }

  /** What both inputs share: the views, the queues of active printers and the rest of the input. */
  #shared(
    now: Date,
    stored: Stored,
  ): { views: PrinterView[]; queues: SchedulerQueue[]; input: SchedulerInput } {
    const { farm: runtime } = this.#deps;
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
    return {
      views,
      queues,
      input: {
        now,
        printers: [],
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
        avoidRunoutsOn: stored.avoidRunoutsOn,
        blockMargin: { share: farm.blockMarginPct / 100, minS: farm.blockMarginMin * 60 },
        fullSpoolG: farm.fullSpoolG,
        deadlineMarginShare: farm.deadlineMarginPct / 100,
      },
    };
  }
}

/** The queues a printer serves. */
function queueIdsOf(queues: SchedulerQueue[], printerId: string): string[] {
  return queues.filter((queue) => queue.printerIds.includes(printerId)).map((queue) => queue.id);
}
