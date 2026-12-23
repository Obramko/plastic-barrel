import {
  type Clock,
  estimateEndsAt,
  FARM_TARGET,
  type FarmHooks,
  type FarmRuntime,
  headNeedsFilament,
  heatSentence,
  type NothingDecision,
  type Presence,
  type PrinterView,
  type PrintRun,
  pausedForSpool,
  printRuns,
  type RunningPrint,
  type RunState,
  type RunVersion,
  resolveSettings,
  type SchedulerInput,
  type SchedulerOrder,
  type SchedulerPrinter,
  type SchedulerPrinterState,
  type SettingContext,
  type SettingValues,
  type Span,
  type VisitValues,
  waitingReadyAt,
  waitsForPerson,
  zoneOf,
} from '@plastic-barrel/core';
import type {
  AccountRepository,
  PlateUploadRepository,
  PrintRunRepository,
  QueueRepository,
  ScheduleRepository,
} from '@plastic-barrel/db';
import type { CatalogInputSource } from './catalog-input.ts';
import { type PreparationHeatDeps, screenPreparationHeat, waitHeat } from './preparation-heat.ts';
import {
  MAX_AGE_MS,
  PresenceInputs,
  type StoredPresence,
  visitValuesOf,
} from './presence-inputs.ts';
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
  const resolved = resolveSettings(
    ['preheatMin', 'startMeshMin', 'runoutIdleMaxMin'],
    values,
    context,
  );
  const seconds = (key: keyof typeof resolved) => resolved[key].value * 60;
  return {
    preheatS: seconds('preheatMin'),
    startMeshS: seconds('startMeshMin'),
    settings: {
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

/** How long a bed measurement is taken to last when the printer's state is read. */
const MEASURING_MS = 45 * 60_000;

/**
 * The scheduler's view of a printer's state (scheduler spec 3.2), where every "never heat this
 * printer" rule is decided (I2). A manual printer that prints or has paused still ends and needs a
 * person, so it counts as busy; the queue leaves it alone either way. An open run that has not
 * reached `printing` makes the printer busy with that run (I17), so a start under way is never
 * ready, and its parts count once, through the running work. A finished plate that still cools is
 * `cooling`, with the same ready time as a plate to clear. A printer that measures its bed is
 * `measuring` from the first command to the last, even while its state still reads idle during
 * homing (bed level plan B5). A printer that heats only for its own preparation of a print
 * (`preparing`, `screenPreparationHeat`) is ready: the farm's start goes on over that heat.
 */
export function stateOf(
  view: PrinterView,
  now: Date,
  run: RunFacts | null = null,
  preparing = false,
): SchedulerPrinterState {
  if (view.mode === 'out_of_service') return { kind: 'unavailable', reason: 'out_of_service' };
  // A view built by hand may carry no bed level; it measures nothing.
  const measuring = view.bedLevel?.running ?? null;
  if (measuring !== null) {
    return { kind: 'measuring', endsAt: new Date(measuring.startedAt.getTime() + MEASURING_MS) };
  }
  const busy = (paused: boolean): SchedulerPrinterState => ({
    kind: 'busy',
    endsAt: run?.endsAt ?? view.endsAt ?? new Date(Number.NaN),
    plateId: run?.plateId ?? null,
    parts: run?.parts ?? [],
    paused,
    needsSpool: paused && pausedForSpool(view),
    ...(view.passes?.clearsItself === true ? { clearsItself: true } : {}),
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
  // An empty printer starts nothing until a person says what is loaded (untracked filament 6.2).
  const empty = (view.empty ?? null) !== null;
  switch (view.state) {
    case 'paused':
      return busy(true);
    case 'awaiting_clear':
      return view.coolingUntil !== null && view.coolingUntil > now
        ? waits('cooling')
        : waits('not_cleared');
    case 'heating':
      if (!preparing) return { kind: 'unavailable', reason: 'heating_by_hand' };
      return empty ? { kind: 'unavailable', reason: 'empty' } : { kind: 'ready' };
    case 'error':
      return { kind: 'unavailable', reason: 'error' };
    default:
      return empty ? { kind: 'unavailable', reason: 'empty' } : { kind: 'ready' };
  }
}

/**
 * Whether a printer chooses a plate itself as soon as a person clears the one on it, so the printers
 * cleared before it may wait for it (rethink spec 7.3a): in auto, on the network, with a cooled plate
 * to clear, no check to confirm and something loaded.
 */
export function choosesOnceCleared(
  view: Pick<PrinterView, 'empty'>,
  state: SchedulerPrinterState,
): boolean {
  return (
    state.kind === 'unavailable' && state.reason === 'not_cleared' && (view.empty ?? null) === null
  );
}

/**
 * What the farm says of the printers in auto that would be ready but for heat with nothing behind it
 * that is neither their own preparation's nor the farm's, such as a bed a person heats: the farm
 * starts nothing on them until it goes off. A guided filament change heats the nozzle and says so
 * itself.
 */
export async function heldByHeat(
  deps: Omit<PreparationHeatDeps, 'farm'> & {
    farm: PreparationHeatDeps['farm'] & Pick<FarmRuntime, 'views'>;
    runs: Pick<PrintRunRepository, 'openRuns'>;
  },
): Promise<NothingDecision[]> {
  const starting = new Set((await deps.runs.openRuns()).map((run) => run.printerId));
  return deps.farm.views().flatMap((view) => {
    if (view.mode !== 'auto' || view.filamentChange != null || starting.has(view.id)) return [];
    const ownHeat = screenPreparationHeat(deps, view, false) || waitHeat(deps, view, false);
    const state = stateOf(view, deps.clock.now(), null, ownHeat);
    if (state.kind !== 'unavailable' || state.reason !== 'heating_by_hand') return [];
    const sentence = heatSentence(view.name);
    return [{ kind: 'nothing', printerId: view.id, why: 'heat', passedOver: [], sentence }];
  });
}

/**
 * A printer as the engine sees it, from its view, the queues it serves, its values and its run;
 * `preparing` says its heat is its own preparation for a print (see `stateOf`).
 */
export function printerOf(
  view: PrinterView,
  facts: { values: PrinterValues; open: OpenRun | null; preparing?: boolean },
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
    power: view.power === null ? null : { sourceId: view.power.sourceId, cost: view.power.cost },
    preheatS: values.preheatS,
    startMeshS: values.startMeshS,
    coolingS: view.coolingS,
    spool: view.spool,
    untracked: view.untracked?.entries ?? null,
    ...((view.tools ?? []).length === 0
      ? {}
      : {
          tools: (view.tools ?? []).map(({ tool, spool, untracked }) => ({
            tool,
            spool,
            untracked: untracked?.entries ?? null,
            empty: headNeedsFilament(view, tool),
          })),
        }),
    state: stateOf(view, now, run, facts.preparing ?? false),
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
    allocation: run.allocation.flatMap(({ orderId, partId, count }) =>
      orderId === null ? [] : [{ orderId, partId, count }],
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
  /** Plates, orders with their demand and plate versions (M2a spec section 7). */
  catalog: Pick<CatalogInputSource, 'build'>;
  runs: Pick<PrintRunRepository, 'openRuns'>;
  /** The one-off files that open runs print, for the slicer's time (plain printing 5.5). */
  uploads: Pick<PlateUploadRepository, 'get'>;
  /** The bed targets the farm holds on a printer, for the heat of a wait (spec 7.3a). */
  bedTargets?: (printerId: string) => ReadonlyMap<string, number> | null;
}

/**
 * Builds the scheduler's input (scheduler spec 2.1) from the farm, in two sizes:
 *
 * - `snapshot` is everything one decision run reads: printers with their open runs and their own
 *   values, plates and orders, and presence, with what the busy printers print. It reads the
 *   database on every call.
 * - `visitInput` is what the visits of the farm read: printers from their views with their own
 *   values, presence and the visit values, and no plates, orders or runs. It answers a printer
 *   update without a query (M11).
 *
 * A printer's values are its settings resolved for it (scheduler spec 12.1a), the same values its
 * settings route gives: the pre-heat and start mesh times over its model, profile and itself. The
 * view carries no model, so those two come from the farm runtime, which resolves them as the print
 * start does.
 *
 * Presence, people and the farm settings come from `presence`, the presence inputs (rethink spec
 * 15.3). What the scheduler adds and takes a database read (the queues and the values each
 * printer's settings reach) is kept with the presence it was read with, until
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
    const { settings } = this.#deps;
    // Every printer's levels in one read of the database, not one read for each printer.
    const contexts = views.map(settingContextOf);
    const values = await settings.valuesForMany(contexts);
    const printerValues: Stored['printerValues'] = new Map(
      views.map((view, i) => [
        view.id,
        { context: JSON.stringify(contexts[i]), values: values[i] ?? {} },
      ]),
    );
    return {
      presence,
      builtAt: now,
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
    const { views, input } = this.#shared(now, stored);
    return {
      ...input,
      printers: views.map((view) =>
        printerOf(
          view,
          {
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
   * itself (ADR 0013). The demand of an order
   * counts every open run, through the running work (I17), and a printer whose start has opened
   * its run is busy with it.
   */
  async snapshot(): Promise<SchedulerSnapshot> {
    const { clock, catalog, runs } = this.#deps;
    const now = clock.now();
    const [stored, books, openRuns] = await Promise.all([
      this.#read(now),
      catalog.build(),
      runs.openRuns(),
    ]);
    const { views, input } = this.#shared(now, stored);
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
      const preparing =
        screenPreparationHeat(this.#deps, view, open !== null) ||
        waitHeat(this.#deps, view, open !== null);
      return printerOf(view, { values, open, preparing }, now);
    });
    const whole: SchedulerInput = {
      ...input,
      printers,
      plates: books.plates,
      orders: books.orders,
    };
    return { input: whole, running };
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
  #shared(now: Date, stored: Stored): { views: PrinterView[]; input: SchedulerInput } {
    const { farm: runtime } = this.#deps;
    const { farm } = stored.presence;
    const zones: Record<string, string> = {};
    const lastVisitAt: Record<string, Date | null> = {};
    for (const location of runtime.locations()) {
      zones[location.id] = zoneOf(location, farm.timeZone);
      lastVisitAt[location.id] = runtime.lastVisitAt(location.id);
    }
    const views = runtime.views();
    return {
      views,
      input: {
        now,
        printers: [],
        plates: [],
        orders: [],
        presence: stored.presence.presence,
        people: stored.presence.people,
        farmValues: visitValuesOf(farm),
        lastVisitAt,
        zones,
        farmZone: farm.timeZone,
      },
    };
  }
}
