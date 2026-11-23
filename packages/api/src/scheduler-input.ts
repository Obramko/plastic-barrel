import {
  type CandidatePlates,
  type Clock,
  estimateEndsAt,
  FARM_TARGET,
  type FarmHooks,
  type FarmRuntime,
  filterSafely,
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
  type SettingValues,
  type Span,
  settingDefinition,
  type VisitValues,
  waitingReadyAt,
  waitsForPerson,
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
import {
  MAX_AGE_MS,
  PresenceInputs,
  type StoredPresence,
  visitValuesOf,
} from './presence-inputs.ts';
import type { PrintBlocks } from './print-blocks.ts';
import type { SettingsService } from './settings.ts';

const TAP = 'scheduler-input';

/**
 * What the scheduler's input adds to the stored presence and takes a database read: the queues and
 * the values each printer's settings reach. It is read again with the presence it was read with.
 */
interface Stored {
  /** The stored presence this read goes with; a new one makes it stale. */
  presence: StoredPresence;
  builtAt: Date;
  /** The queues and the printers that serve them; a queue change drops them. */
  queues: SchedulerQueue[];
  /**
   * The stored values each printer's context reaches, by printer id, with that context as JSON: a
   * printer that moved or got another profile no longer matches and makes the read stale.
   */
  printerValues: Map<string, { context: string; values: SettingValues }>;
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
 * Presence, people, the farm settings and the days that avoid runouts come from `presence`, the
 * presence inputs (rethink spec 15.3). What the scheduler adds and takes a database read (the queues
 * and the values each printer's settings reach) is kept with the presence it was read with, until
 * that presence is read again, a queue changes, a printer appears, moves or gets another profile,
 * or a quarter of an hour has passed.
 */
export class SchedulerInputs {
  readonly #deps: SchedulerInputsDeps;
  /** Presence, people and the farm settings, which are not the scheduler's (rethink spec 15.3). */
  readonly presence: PresenceInputs;
  #stored: Promise<Stored> | null = null;
  /** Counts changes, so a read that started before one is not kept. */
  #generation = 0;
  readonly #queueListeners = new Set<() => void>();
  readonly #stopPresence: () => void;

  constructor(deps: SchedulerInputsDeps) {
    this.#deps = deps;
    this.presence = new PresenceInputs(deps);
    // The presence inputs drop their read on a change of presence or of a setting on any level.
    this.#stopPresence = this.presence.onChange(() => this.#drop());
    deps.hooks.queueChanged.tapPromise(TAP, async () => {
      this.#drop();
      for (const listener of this.#queueListeners) listener();
    });
  }

  /** Stops listening to settings changes, the farm's and every level's. */
  close(): void {
    this.#stopPresence();
    this.presence.close();
  }

  /**
   * Calls `listener` after presence, a setting or a queue changed and the stored inputs were
   * dropped, so the next `build` reads them again; returns a function that stops it.
   */
  onChange(listener: () => void): () => void {
    const stop = this.presence.onChange(listener);
    this.#queueListeners.add(listener);
    return () => {
      stop();
      this.#queueListeners.delete(listener);
    };
  }

  #drop(): void {
    this.#generation += 1;
    this.#stored = null;
  }

  async #read(now: Date): Promise<Stored> {
    const presence = await this.presence.read(now);
    const views = this.#deps.farm.views();
    if (this.#stored !== null) {
      const stored = await this.#stored;
      const age = now.getTime() - stored.builtAt.getTime();
      if (
        stored.presence === presence &&
        age >= 0 &&
        age < MAX_AGE_MS &&
        views.every(
          (view) =>
            stored.printerValues.get(view.id)?.context === JSON.stringify(settingContextOf(view)),
        )
      ) {
        return stored;
      }
    }
    const generation = this.#generation;
    const reading = this.#load(now, presence, views);
    // A change made while this read was on its way makes it stale: answer it, but do not keep it.
    if (generation === this.#generation) this.#stored = reading;
    try {
      return await reading;
    } catch (error) {
      if (this.#stored === reading) this.#stored = null;
      throw error;
    }
  }

  async #load(now: Date, presence: StoredPresence, views: PrinterView[]): Promise<Stored> {
    const { settings, queues } = this.#deps;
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
      presence,
      builtAt: now,
      queues: await queues.schedulerQueues(),
      printerValues,
    };
  }

  /** Presence for the reminders; see `PresenceInputs.recentPresence`. */
  recentPresence(): Promise<Presence[]> {
    return this.presence.recentPresence();
  }

  /** The breaks of that presence; see `PresenceInputs.recentBreaks`. */
  recentBreaks(): Promise<Presence[]> {
    return this.presence.recentBreaks();
  }

  /** What the next visit of a location knows of presence; see `PresenceInputs.presenceFor`. */
  presenceFor(
    locationId: string,
    now: Date,
  ): Promise<{ windows: Span[] | null; inForce: VisitValues }> {
    return this.presence.presenceFor(locationId, now);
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
      farm: { [FARM_TARGET]: stored.presence.farm },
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
    const { farm } = stored.presence;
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
        presence: markFree(stored.presence.presence, stored.presence.free),
        people: stored.presence.people,
        farmValues: visitValuesOf(farm),
        lastVisitAt,
        zones,
        farmZone: farm.timeZone,
        blocks: [],
        runoutPolicy: farm.runoutPolicy,
        avoidRunoutsOn: stored.presence.avoidRunoutsOn,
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
