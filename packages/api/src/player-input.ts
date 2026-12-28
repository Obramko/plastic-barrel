import {
  addDays,
  type BlockedStretch,
  type ConfirmReason,
  type DecideBlock,
  type DecideInput,
  type DecideLocation,
  type DecidePlate,
  type DecidePrinter,
  type DensityOf,
  effectiveSettings,
  type FarmAction,
  type FarmRuntime,
  type ForecastLoop,
  type GroupPick,
  type HeldPrinter,
  leftOutByBlock,
  localDate,
  localToInstant,
  type MeasurementNeed,
  type MeasurementSchedule,
  measurementNeedAt,
  type NamedSpoolCorrection,
  type OrderState,
  type orderAccepts,
  type Paused,
  type PlannedVisitTime,
  pauseAction,
  presenceEndOf,
  type Queue,
  type QueueRow,
  resolveSetting,
  type SchedulerInput,
  type SchedulerPlate,
  type SchedulerPrinter,
  SETTINGS,
  type SettingContext,
  type Spool,
  settingDefinition,
  spoolmanWeightOf,
  stretchAt,
  type UntrackedEntry,
  valuesInForce,
  visitForecast,
  type visitReadyOf,
  walkOrder,
  windowsOf,
} from '@plastic-barrel/core';
import type {
  ColourRepository,
  EffectRepository,
  OrderRepository,
  Pause,
  PauseRepository,
  QueueRepository,
} from '@plastic-barrel/db';
import { colourNamesOf, spoolColourName } from './colour-names.ts';
import {
  confirmsFilament,
  type HeadContext,
  type HeadFilament,
  headRunouts,
  type ListProfile,
  meetsRules,
  misfitTools,
  type PlateFilament,
  rememberedMisfits,
  rememberedPerPlate,
} from './head-fit.ts';
import type { PrintBlocks } from './print-blocks.ts';
import type { PrinterDensities } from './printer-densities.ts';
import type { EndingPass } from './run-loops.ts';
import type { RunTracker } from './run-tracker.ts';
import { choosesOnceCleared, type SchedulerInputs } from './scheduler-input.ts';
import type { SettingsService } from './settings.ts';
import type { ServerSpoolmanDirectory } from './spoolman-directory.ts';

/** How far ahead the block chains are read for a printer's kind (spec 7.6a). */
const BLOCK_LOOK_MS = 8 * 86_400_000;

/** The longest wait of `chooseTogetherMin`: the farm's actions read back for clears. */
const CHOOSE_TOGETHER_MAX_MS =
  (SETTINGS.chooseTogetherMin.type.kind === 'integer'
    ? SETTINGS.chooseTogetherMin.type.maximum
    : 60) *
  60 *
  1000;

/** A block that a person has to lift ends, for the player, never. */
const NEVER = new Date(8.64e15);

export interface PlayerInputsDeps {
  schedulerInputs: Pick<SchedulerInputs, 'snapshot'>;
  queues: Pick<QueueRepository, 'forPrinter'>;
  orders: Pick<OrderRepository, 'shelf'>;
  spoolman: Pick<ServerSpoolmanDirectory, 'filaments'>;
  blocks: Pick<PrintBlocks, 'schedule' | 'inForce' | 'featureOn'>;
  settings: Pick<SettingsService, 'farm' | 'valuesForMany'>;
  /** The density a gram of each filament is counted at on each printer; without it a plate takes the slicer's grams. */
  densities?: Pick<PrinterDensities, 'on'>;
  farm: Pick<FarmRuntime, 'view' | 'hold'> & Partial<Pick<FarmRuntime, 'printerSettings'>>;
  /**
   * The farm's actions at a location since a moment, for when each ready printer was cleared
   * (spec 7.3a); no printer waits for its visit when left out.
   */
  farmActions?: { since(locationId: string, from: Date): Promise<FarmAction[]> };
  colours: Pick<ColourRepository, 'listNamed' | 'namedFilaments' | 'listProfiles'>;
  effects: Pick<EffectRepository, 'list'>;
  /** The pauses in force (spec 11.7); none when left out. */
  pauses?: Pick<PauseRepository, 'list'>;
  /**
   * When a printer's controlled bed measurements fall due (bed level 6.1, 6.5); null while
   * automatic measurement is off for it or it cannot measure. The player places a due or forced
   * one in front of a plate (spec 10.6). No printer measures when left out.
   */
  bedSchedule?(printer: { id: string; preheatS: number }): Promise<MeasurementSchedule | null>;
  /**
   * The files under way that print their plate several times (repeated G-code design 5.4): a pass
   * about to end is decided about like a printer that turns free. None when left out.
   */
  loops?: Pick<RunTracker, 'ending' | 'loopUnderWay'>;
}

/**
 * The printers that wait for a person before they can start anything, and those busy until a
 * moment without one, from their state now: a printer that needs a check is free once a visit has
 * checked it; a paused print prints on from the visit that sees to it for as long as it had left
 * (its end is unknown when the printer gives no estimate); a bed measurement keeps its printer
 * until it ends, and so does a print whose plate clears itself.
 */
export function heldOf(
  printers: readonly Pick<SchedulerPrinter, 'id' | 'state'>[],
  now: Date,
): { held: Map<string, HeldPrinter>; busyUntil: Map<string, Date> } {
  const held = new Map<string, HeldPrinter>();
  const busyUntil = new Map<string, Date>();
  for (const { id, state } of printers) {
    if (state.kind === 'measuring') busyUntil.set(id, state.endsAt);
    else if (state.kind === 'busy' && !state.paused && state.clearsItself === true) {
      if (!Number.isNaN(state.endsAt.getTime())) busyUntil.set(id, state.endsAt);
    } else if (state.kind === 'unavailable' && state.reason === 'needs_check') {
      held.set(id, { readyAt: state.readyAt ?? now, action: 'check', printsOnS: null });
    } else if (state.kind === 'busy' && state.paused) {
      const leftMs = state.endsAt.getTime() - now.getTime();
      held.set(id, {
        readyAt: now,
        action: pauseAction(state),
        printsOnS: Number.isNaN(leftMs) ? null : Math.max(0, Math.round(leftMs / 1000)),
      });
    }
  }
  return { held, busyUntil };
}

/**
 * The printers that print or whose plate waits, from their state now: when each plate is ready for
 * a person, or that nobody knows when. Read from the state and not from the planned visits, which
 * leave out a plate that ends after the last known presence, a print with no estimate and a printer
 * under a print block: those printers are busy all the same. No visit takes a blocked printer's
 * plate before the block ends, so it is ready no earlier than that. The printers of `heldOf` that
 * a person sees to are not here.
 */
export function occupiedOf(
  printers: readonly Pick<SchedulerPrinter, 'id' | 'state' | 'coolingS'>[],
  now: Date,
  options: Parameters<typeof visitReadyOf>[1],
): { waiting: Map<string, Date>; endUnknown: Set<string> } {
  const waiting = new Map<string, Date>();
  const endUnknown = new Set<string>();
  for (const { id, state, coolingS } of printers) {
    let readyAt: number;
    if (state.kind === 'busy' && !state.paused && state.clearsItself === true) {
      if (Number.isNaN(state.endsAt.getTime())) endUnknown.add(id);
      continue;
    }
    if (state.kind === 'busy' && !state.paused) {
      readyAt = state.endsAt.getTime() + coolingS * 1000;
    } else if (
      state.kind === 'unavailable' &&
      state.reason !== 'needs_check' &&
      state.readyAt !== undefined
    ) {
      readyAt = state.readyAt.getTime();
    } else continue;
    const block = leftOutByBlock(id, now, options) ? options.blocks?.[id] : undefined;
    if (Number.isNaN(readyAt) || block?.until === null) endUnknown.add(id);
    else waiting.set(id, new Date(Math.max(readyAt, block?.until.getTime() ?? 0)));
  }
  return { waiting, endUnknown };
}

/** What a printer's functions read, as data, for a scheduler outside the server (spec 11.6e). */
export interface PrinterFacts {
  placeId: string | null;
  /** Its print block stretches for the next eight days; `to` null for one a person lifts. */
  blocks: Array<{ from: Date; to: Date | null }>;
  spool: {
    spoolId: string | null;
    filamentId: string | null;
    material: string;
    colour: string | null;
    remainingG: number | null;
    /** What Spoolman shows, and why the farm's number differs (corrected grams design). */
    spoolmanG: number | null;
    correction: NamedSpoolCorrection | null;
  } | null;
}

/**
 * Whether the filament of head `tool` would suit a row's plate with `spool` on it (filament change
 * design, "Which spool is suggested"); the other heads are not asked.
 */
export type TakesSpool = (
  row: Pick<QueueRow, 'rules' | 'orderId'>,
  plateId: string,
  tool: number,
  spool: Pick<Spool, 'filamentId' | 'material'>,
) => boolean;

/** The facts behind a snapshot's functions (spec 11.6e). */
export interface SnapshotFacts {
  printers: Map<string, PrinterFacts>;
  /** The filament each plate takes, in grams, by plate id. */
  plateGrams: Map<string, number>;
  /** By printer id, whether a row's plate would print with another spool on one of its heads. */
  takesSpool: Map<string, TakesSpool>;
}

/** The snapshot a scheduler decides on, with what the server needs around it. */
export interface PlayerSnapshot {
  input: DecideInput;
  /** Every printer the forecast plays, ready or not, in auto or by hand. */
  auto: DecidePrinter[];
  /** When each printer that prints or waits for a person is cleared, from the visit forecast. */
  busy: Map<string, Date>;
  /**
   * When the plate of each printer that prints or waits to be cleared is ready for a person,
   * whether or not a visit is planned for it.
   */
  waiting: Map<string, Date>;
  /**
   * The printers that print with no end known, or whose plate waits under a print block a person
   * lifts: busy for the whole forecast. Left out by snapshots built for tests.
   */
  endUnknown?: Set<string>;
  /**
   * The clearing hold in force (spec 4.2.15), until its end or with `until` null without one: the
   * forecast's visits clear no plate before it ends. Absent without a hold.
   */
  clearingHold?: { until: Date | null };
  /**
   * The printers that start nothing until a person has been to them: one that needs a check, one
   * whose print is paused. Left out by snapshots built for tests.
   */
  held?: Map<string, HeldPrinter>;
  /** The printers busy until a moment without a person: a bed measurement that runs. */
  busyUntil?: Map<string, Date>;
  /** The files the scheduler started that may print their plate once more, by printer. */
  loops?: Map<string, ForecastLoop>;
  /** The passes among them that are about to end: `input.printers` holds their printers too. */
  ending?: Map<string, EndingPass>;
  /** Such passes on printers the scheduler no longer starts anything on, so their files are to end. */
  given?: EndingPass[];
  /** When the bed measurements of each printer in auto fall due; one not here measures nothing. */
  measurements?: Map<string, MeasurementSchedule>;
  /** What the farm plans its visits with (scheduler spec 4.6), for the forecast's own visits. */
  visitValues: Pick<SchedulerInput, 'farmValues' | 'people' | 'lastVisitAt'>;
  /** The facts behind the printers' functions; left out by snapshots built for tests. */
  facts?: SnapshotFacts;
}

/** What `snapshot` decides for. */
export interface SnapshotOptions {
  /**
   * These printers, as if ready now, whatever their state or mode: the start dialog asks what a
   * printer would take (spec 10.2). Left out: the printers in auto that are ready.
   */
  asIfReady?: readonly string[];
}

/**
 * The rows of a printer's queues whose colour rules its loaded spool does not meet, read with the
 * player's own test on the printer as if it were ready now (spec 6.5): a start by hand counts for
 * none of them, as the player starts none of them. Null for a printer the player does not know.
 */
export async function rowsRefusingSpool(
  inputs: { snapshot(options: SnapshotOptions): Promise<Pick<PlayerSnapshot, 'input'>> },
  printerId: string,
): Promise<string[] | null> {
  const { input } = await inputs.snapshot({ asIfReady: [printerId] });
  const printer = input.printers.find((one) => one.id === printerId);
  if (printer === undefined) return null;
  const meets = printer.meetsRules ?? printer.takes;
  return printer.queueIds
    .flatMap((queueId) => input.queues.get(queueId)?.rows ?? [])
    .filter((row) => !row.plateIds.some((plateId) => meets(row, plateId)))
    .map((row) => row.id);
}

/** Whether a printer's filament takes at least one plate of a row. */
export function takesRow(
  printer: Pick<DecidePrinter, 'takes'>,
  row: Pick<QueueRow, 'rules' | 'orderId' | 'plateIds'>,
): boolean {
  return row.plateIds.some((plateId) => printer.takes(row, plateId));
}

/** A plate as the player sees it, from the catalog's input. */
export function decidePlate(plate: SchedulerPlate): DecidePlate {
  const confirm: ConfirmReason[] = [];
  if (plate.slots.some((slot) => slot.feed === 'pause')) confirm.push('pause_change');
  const printS = plate.historyS ?? plate.durationS;
  return {
    id: plate.id,
    name: plate.name,
    profileId: plate.profileId,
    requiredTags: plate.requiredTags,
    versionId: plate.versionId,
    bedTempC: plate.bedTempC,
    printS: printS > 0 ? printS : null,
    yields: plate.yields,
    confirm,
    repeat: plate.repeat ?? null,
    clearsItself: plate.clearsItself === true,
  };
}

/** The spool a decision names, as in "nothing fits its white PLA": the farm's name for its colour. */
export function decideSpool(
  spool: Pick<Spool, 'source' | 'filamentId' | 'colour' | 'material'> | null,
  names: ReadonlyMap<string, string>,
): DecidePrinter['spool'] {
  return spool === null
    ? null
    : { material: spool.material, colour: spoolColourName(spool, names) };
}

/**
 * A printer's list without tracking as a decision names it (untracked filament design 8.6): each
 * profile, with the colours ticked in brackets, by the farm's names.
 */
export function untrackedSpool(
  entries: readonly UntrackedEntry[],
  profiles: readonly ListProfile[],
  colourNames: ReadonlyMap<string, string>,
): DecidePrinter['spool'] {
  const material = entries
    .map((entry) => {
      const name = profiles.find((profile) => profile.id === entry.filamentProfileId)?.name ?? '';
      const colours = entry.namedColourIds.map((id) => colourNames.get(id) ?? '').filter(Boolean);
      return colours.length === 0 ? name : `${name} (${colours.join(', ')})`;
    })
    .join(', ');
  return { material, colour: null };
}

/**
 * What the tools of a printer hold as a decision names them (untracked filament per head design
 * 6.3): "T0 Tabby PLA (white); T1 orange PLA", the tools with known filament only.
 */
export function spoolsOnTools(
  heads: NonNullable<SchedulerPrinter['tools']>,
  known: (loaded: HeadFilament) => DecidePrinter['spool'],
): DecidePrinter['spool'] {
  const named = heads.flatMap((head) => {
    const spool = known(head);
    if (spool === null) return [];
    return [`T${head.tool} ${[spool.colour, spool.material].filter(Boolean).join(' ')}`];
  });
  return named.length === 0 ? null : { material: named.join('; '), colour: null };
}

/**
 * The player's snapshot of the farm (scheduler rethink spec 11.1): the printers to decide for with
 * the queues they walk, the plates, the orders' states, and per location the presence, the end of
 * today's presence, the planned visits and the visit tolerance in force.
 */
export class PlayerInputs {
  readonly #deps: PlayerInputsDeps;
  /**
   * The printers a block that asks for a person held while they stood ready, with the block's end
   * (spec 4.3.17, rethink 10.4). Their first start after the block waits for a person too, also when
   * the block had no pre-heat lead and however long after its end the player gets to them. A printer
   * that stops being ready, as a start makes it, is forgotten; so is every one after a restart.
   */
  readonly #heldByBlock = new Map<string, Date>();

  constructor(deps: PlayerInputsDeps) {
    this.#deps = deps;
  }

  async snapshot(options: SnapshotOptions = {}): Promise<PlayerSnapshot> {
    const { schedulerInputs, orders, spoolman, blocks, settings } = this.#deps;
    const [{ input: whole }, shelf, filaments, farmSettings, lists, pauses] = await Promise.all([
      schedulerInputs.snapshot(),
      orders.shelf(),
      spoolman.filaments(),
      settings.farm(),
      listContext(this.#deps.colours),
      // Every pause: the scheduler reads each one's end against the moment it decides for.
      this.#deps.pauses?.list() ?? Promise.resolve([]),
    ]);
    const { language } = effectiveSettings(farmSettings, {});
    const colourNames = await colourNamesOf(this.#deps.colours, this.#deps.effects, language);
    const now = whole.now;
    const fullSpoolG = effectiveSettings(farmSettings, {}).fullSpoolG;
    const visitOptions = {
      blocks: blocks.inForce(),
      blockedPrintsCall: effectiveSettings(farmSettings, {}).blockedPrintsCall === 'on',
    };
    const hold = this.#deps.farm.hold();
    const clearingHold = hold === null ? null : { until: hold.endsAt };
    const forecast = visitForecast(whole, { ...visitOptions, clearingHold });
    const busy = new Map<string, Date>();
    const waiting = new Map<string, Date>();
    // The printers the visit under way sees to (spec 7.3a).
    const visiting = new Set<string>();
    const visits = new Map<string, PlannedVisitTime[]>();
    for (const { locationId, visits: planned } of forecast.locations) {
      visits.set(
        locationId,
        planned.map((visit) => ({
          at: visit.at,
          opensAt: visit.opensAt,
          latestAt: visit.latestAt,
          printerIds: visit.printers.map((printer) => printer.printerId),
        })),
      );
      for (const visit of planned) {
        for (const printer of visit.printers) {
          busy.set(printer.printerId, printer.doneAt);
          if (printer.action === 'clear') waiting.set(printer.printerId, printer.readyAt);
          if (printer.action === 'clear' && printer.readyAt.getTime() <= now.getTime()) {
            visiting.add(printer.printerId);
          }
        }
      }
    }
    // A plate no visit clears still keeps its printer: the presence known ends before it, or a hold
    // or a print block leaves it on the bed.
    const occupied = occupiedOf(whole.printers, now, visitOptions);
    for (const [id, readyAt] of occupied.waiting) {
      if (!waiting.has(id)) waiting.set(id, readyAt);
    }
    const asked = options.asIfReady === undefined ? null : new Set(options.asIfReady);
    const playing = whole.printers.filter((printer) => this.#plays(printer));
    const { ending, given } = this.#ending(asked === null ? whole.printers : []);
    // Only a printer in auto is ever `ready`: a manual one is unavailable to the scheduler.
    const chosen = whole.printers.filter((printer) =>
      asked === null
        ? printer.state.kind === 'ready' || ending.has(printer.id)
        : asked.has(printer.id),
    );
    const players = [...new Set([...playing, ...chosen])];
    const queues = new Map<string, Queue>();
    const contexts = new Map<string, SettingContext & { queue: string }>();
    const world = (orderId: string | null) => ({ ...shelf.world(orderId ?? ''), filaments });
    const plates = new Map(whole.plates.map((plate) => [plate.id, decidePlate(plate)]));
    const grams = new Map(whole.plates.map((plate) => [plate.id, plate.filamentG]));
    const uses = new Map(
      whole.plates.map((plate) => [
        plate.id,
        {
          slots: plate.slots.map((slot) => ({ ...slot, grams: slot.filamentG })),
          roles: plate.roles,
          grams: plate.filamentG,
        },
      ]),
    );
    const materials = new Map(filaments?.map((one) => [one.id, one.material]));
    const materialOf = (filamentId: string) => materials.get(filamentId) ?? null;
    const densityOn = (await this.#deps.densities?.on()) ?? (() => null);
    const facts: SnapshotFacts = {
      printers: new Map(),
      plateGrams: grams,
      takesSpool: new Map(),
    };
    // The player measures only printers in auto, and those it is asked about as if ready now.
    const measuring = players.filter(
      (printer) => chosen.includes(printer) || this.#deps.farm.view(printer.id)?.mode === 'auto',
    );
    const measurements = new Map(
      (
        await Promise.all(
          measuring.map(
            async (printer) =>
              [printer.id, (await this.#deps.bedSchedule?.(printer)) ?? null] as const,
          ),
        )
      ).flatMap(([id, schedule]) => (schedule === null ? [] : [[id, schedule] as const])),
    );
    const needOf = (id: string): MeasurementNeed | null => {
      const schedule = measurements.get(id);
      return schedule === undefined ? null : measurementNeedAt(schedule, now);
    };
    const { held, busyUntil } = heldOf(players, now);
    const loops = this.#loops(players, {
      waiting,
      held,
      busyUntil,
      endUnknown: occupied.endUnknown,
    });
    const walks = await Promise.all(
      players.map(async (printer) => {
        const walk = await this.#deps.queues.forPrinter(printer.id);
        return { printer, ordered: walkOrder(walk.own, walk.location, walk.ownOnly) };
      }),
    );
    // In the printers' order, not in the order the database answers: a forecast of the same farm is
    // reused only when its queues read the same.
    for (const { printer, ordered } of walks) {
      for (const queue of ordered) {
        queues.set(queue.id, queue);
        contexts.set(queue.id, { location: printer.locationId, queue: queue.id });
      }
    }
    const auto = await Promise.all(
      walks.map(({ printer, ordered }) =>
        this.#printer(printer, ordered, now, {
          world,
          shelf,
          materialOf,
          uses,
          colourNames,
          lists,
          facts,
          fullSpoolG,
          densityOn,
          measurement: needOf(printer.id),
        }),
      ),
    );
    const cleared = await this.#clearedAt(chosen, now);
    const groupPick = await this.#groupPicks([...contexts.values()]);
    const decided = auto
      .filter((printer) => chosen.some((one) => one.id === printer.id))
      .map((printer): DecidePrinter => {
        const pass = ending.get(printer.id);
        const freeAt = this.#deps.farm.view(printer.id)?.passes?.endsAt ?? now;
        return {
          ...printer,
          clearedAt: cleared.get(printer.id) ?? null,
          ...(pass === undefined
            ? {}
            : { loop: { versionId: pass.versionId, freeAt, refilled: pass.refilled } }),
        };
      });
    // Of the printers the visit under way sees to, those that choose a plate after it (spec 7.3a).
    const choosing = new Set(
      whole.printers.flatMap(({ id, state }) => {
        const view = this.#deps.farm.view(id);
        const chooses = visiting.has(id) && view !== null && choosesOnceCleared(view, state);
        return chooses ? [id] : [];
      }),
    );
    const locations = new Map<string, DecideLocation>();
    for (const locationId of new Set(auto.map((printer) => printer.locationId))) {
      const here = whole.printers.find((printer) => printer.locationId === locationId);
      const togetherMin =
        here === undefined
          ? 0
          : (this.#deps.farm.printerSettings?.(here.id)?.chooseTogetherMin.value ??
            SETTINGS.chooseTogetherMin.default);
      locations.set(locationId, {
        ...this.#location(whole, locationId, visits.get(locationId) ?? []),
        togetherS: togetherMin * 60,
      });
    }
    const printerNames = new Map(whole.printers.map((printer) => [printer.id, printer.name]));
    return {
      input: {
        now,
        printers: decided,
        clearing: auto.filter((printer) => choosing.has(printer.id)),
        queues,
        plates,
        orders: new Map(shelf.orders.map((order) => [order.id, order.state as OrderState])),
        locations,
        printerNames,
        personNames: new Map(Object.entries(whole.people).map(([id, person]) => [id, person.name])),
        paused: pausedOf(pauses),
        groupPick,
      },
      auto,
      busy,
      waiting,
      endUnknown: occupied.endUnknown,
      ...(clearingHold === null ? {} : { clearingHold }),
      held,
      busyUntil,
      loops,
      ending,
      given,
      measurements,
      visitValues: {
        farmValues: whole.farmValues,
        people: whole.people,
        lastVisitAt: whole.lastVisitAt,
      },
      facts,
    };
  }

  /** What each queue takes from a group first (order dates spec), by queue id. */
  async #groupPicks(
    contexts: ReadonlyArray<SettingContext & { queue: string }>,
  ): Promise<Map<string, GroupPick>> {
    const values = await this.#deps.settings.valuesForMany(contexts);
    const definition = settingDefinition('groupPick');
    return new Map(
      contexts.map((context, i) => [
        context.queue,
        resolveSetting(definition, values[i] ?? {}, context).value,
      ]),
    );
  }

  /**
   * The passes about to end of the files the scheduler started: those it decides about, on printers
   * in auto, and those on printers it starts nothing on any more.
   */
  #ending(printers: readonly SchedulerPrinter[]) {
    const ending = new Map<string, EndingPass>();
    const given: EndingPass[] = [];
    for (const { id, state } of printers) {
      const pass = this.#deps.loops?.ending(id) ?? null;
      if (pass === null || !pass.auto || (state.kind === 'busy' && state.paused)) continue;
      if (state.kind === 'busy' && this.#deps.farm.view(id)?.mode === 'auto') ending.set(id, pass);
      else given.push(pass);
    }
    return { ending, given };
  }

  /**
   * The files the scheduler started that may go on, for the forecast. Their printers are busy until
   * the pass under way ends and no longer, whatever the maps given say of the whole print.
   */
  #loops(
    printers: readonly SchedulerPrinter[],
    busy: {
      waiting: Map<string, Date>;
      held: Map<string, HeldPrinter>;
      busyUntil: Map<string, Date>;
      endUnknown: Set<string>;
    },
  ): Map<string, ForecastLoop> {
    const loops = new Map<string, ForecastLoop>();
    for (const { id, state } of printers) {
      const loop = this.#deps.loops?.loopUnderWay(id) ?? null;
      const pass = this.#deps.farm.view(id)?.passes ?? null;
      if (loop === null || !loop.auto || loop.passesLeft === 0) continue;
      if (state.kind !== 'busy' || pass?.endsAt == null) continue;
      const { plateId, versionId, passesLeft } = loop;
      loops.set(id, { id: loop.id, plateId, versionId, pass: loop.pass, passesLeft });
      const hold = busy.held.get(id);
      if (hold !== undefined) busy.held.set(id, { ...hold, printsOnS: pass.remainingS });
      else {
        busy.waiting.delete(id);
        busy.endUnknown.delete(id);
        busy.busyUntil.set(id, pass.endsAt);
      }
    }
    return loops;
  }

  /**
   * The block the printer decides under: the one in force now, or the one that held it ready and
   * asks for a person after it, until its first start (`#heldByBlock`).
   */
  #blockOf(
    printer: SchedulerPrinter,
    blocksOn: boolean,
    stretch: BlockedStretch | null,
  ): DecideBlock | null {
    const ready = printer.state.kind === 'ready';
    if (stretch !== null) {
      if (ready && !stretch.policy.autoStartAfter) {
        this.#heldByBlock.set(printer.id, stretch.to ?? NEVER);
      } else if (ready) this.#heldByBlock.delete(printer.id);
      return {
        endsAt: stretch.to ?? NEVER,
        preheatS: stretch.policy.preheatBeforeEndMin * 60,
        autoStart: stretch.policy.autoStartAfter,
        measurementsAllowed: stretch.policy.measurementsAllowed,
      };
    }
    const heldUntil = this.#heldByBlock.get(printer.id);
    if (!ready || !blocksOn || heldUntil === undefined) {
      if (!ready || !blocksOn) this.#heldByBlock.delete(printer.id);
      return null;
    }
    return { endsAt: heldUntil, preheatS: 0, autoStart: false, measurementsAllowed: true };
  }

  /**
   * Whether the forecast plays the printer: one that can print, in auto or by hand. People at a
   * manual printer take "Next from the queues" too, so the queue ends count it; only the player's
   * starts are for printers in auto (spec 10.1).
   */
  #plays(printer: SchedulerPrinter): boolean {
    if (this.#deps.farm.view(printer.id)?.mode === 'out_of_service') return false;
    const { state } = printer;
    return !(
      state.kind === 'unavailable' &&
      (state.reason === 'offline' || state.reason === 'error' || state.reason === 'out_of_service')
    );
  }

  /**
   * When each printer's plate was last cleared, from the farm's actions of the longest wait the
   * setting allows (spec 7.3a); a printer cleared before that, or never, is left out.
   */
  async #clearedAt(printers: readonly SchedulerPrinter[], now: Date): Promise<Map<string, Date>> {
    const actions = this.#deps.farmActions;
    const cleared = new Map<string, Date>();
    if (actions === undefined || printers.length === 0) return cleared;
    const from = new Date(now.getTime() - CHOOSE_TOGETHER_MAX_MS);
    const ids = new Set(printers.map((printer) => printer.id));
    for (const locationId of new Set(printers.map((printer) => printer.locationId))) {
      for (const action of await actions.since(locationId, from)) {
        if (action.kind !== 'plate_cleared' || action.printerId === null) continue;
        if (ids.has(action.printerId)) cleared.set(action.printerId, action.at);
      }
    }
    return cleared;
  }

  #location(
    whole: SchedulerInput,
    locationId: string,
    planned: PlannedVisitTime[],
  ): DecideLocation {
    const presence = whole.presence.filter((stretch) => stretch.locationId === locationId);
    const windows = windowsOf(presence);
    const zone = whole.zones[locationId] ?? whole.farmZone;
    const dayEnd = localToInstant(addDays(localDate(whole.now, zone), 1), '00:00', zone);
    return {
      id: locationId,
      zone,
      presence: windows,
      people: presence.map(({ userId, from, to }) => ({ userId, from, to })),
      presenceEnd: presenceEndOf(windows, whole.now, dayEnd),
      visits: planned,
      toleranceS: valuesInForce(
        { presence, farmValues: whole.farmValues, people: whole.people },
        whole.now,
      ).toleranceS,
    };
  }

  #printer(
    printer: SchedulerPrinter,
    ordered: Queue[],
    now: Date,
    context: {
      world: (orderId: string | null) => Parameters<typeof orderAccepts>[3];
      shelf: Awaited<ReturnType<OrderRepository['shelf']>>;
      materialOf: HeadContext['materialOf'];
      /** What the tools of a printer are asked about each plate. */
      uses: Map<string, PlateFilament>;
      colourNames: ReadonlyMap<string, string>;
      /** The profiles and named colours that lists without tracking name. */
      lists: { profiles: ListProfile[]; named: ReadonlyMap<string, string> };
      facts: SnapshotFacts;
      /** The farm's weight of a full spool, for a spool whose own Spoolman does not know. */
      fullSpoolG: number;
      densityOn: (printerId: string, filamentId: string | null) => number | null;
      measurement: MeasurementNeed | null;
    },
  ): DecidePrinter {
    const { blocks } = this.#deps;
    const filamentId = printer.spool?.filamentId ?? null;
    const heads = printer.tools ?? [];
    const fit: HeadContext = {
      profiles: context.lists.profiles,
      namedOf: context.shelf.namedOf,
      materialOf: context.materialOf,
      world: context.world,
    };
    const nowhere: PlateFilament = { slots: [], roles: [], grams: 0 };
    const useOf = (plateId: string) => context.uses.get(plateId) ?? nowhere;
    const misfits: NonNullable<DecidePrinter['misfits']> = rememberedMisfits(printer, useOf, fit);
    const known = ({ spool, untracked = null }: HeadFilament) =>
      untracked === null
        ? decideSpool(spool, context.colourNames)
        : untrackedSpool(untracked, context.lists.profiles, context.lists.named);
    const densityOf: DensityOf = (id) => context.densityOn(printer.id, id);
    const weights = ({ spool }: HeadFilament) => [
      spool?.remainingG ?? null,
      spool?.initialG ?? context.fullSpoolG,
      densityOf(spool?.filamentId ?? null),
    ];
    const blocksOn = blocks.featureOn();
    const stretches = blocksOn
      ? blocks.schedule.stretches(printer.id, now, new Date(now.getTime() + BLOCK_LOOK_MS))
      : [];
    const stretch = stretchAt(stretches, now);
    const block = this.#blockOf(printer, blocksOn, stretch);
    const queueIds = ordered.map((queue) => queue.id);
    const startS = printer.preheatS + printer.startMeshS;
    context.facts.takesSpool.set(printer.id, (row, plateId, tool, { filamentId: id, material }) => {
      const spool: Spool = {
        id: null,
        filamentId: id,
        material,
        colour: '',
        remainingG: null,
        initialG: null,
        source: 'spoolman',
      };
      const holds = { spool, untracked: null, empty: false };
      const asked =
        heads.length === 0
          ? { ...printer, ...holds }
          : {
              ...printer,
              tools: heads.map((head) => (head.tool === tool ? { ...head, ...holds } : head)),
            };
      return !misfitTools(asked, useOf(plateId), row, fit).includes(tool);
    });
    context.facts.printers.set(printer.id, {
      placeId: printer.placeId,
      blocks: stretches.map((one) => ({ from: one.from, to: one.to })),
      spool:
        printer.spool === null
          ? null
          : {
              spoolId: printer.spool.id ?? null,
              filamentId,
              material: printer.spool.material,
              colour: printer.spool.colour ?? null,
              remainingG: printer.spool.remainingG,
              ...spoolmanWeightOf(printer.spool),
            },
    });
    return {
      id: printer.id,
      name: printer.name,
      locationId: printer.locationId,
      profileId: printer.profileId,
      tags: printer.tags,
      coolingS: printer.coolingS,
      startS,
      queueIds,
      takes: (row, plateId) => misfits(row, plateId).length === 0,
      meetsRules: (row, plateId) => meetsRules(printer, useOf(plateId), row, fit),
      confirms: rememberedPerPlate((row, plateId) =>
        confirmsFilament(printer, useOf(plateId), row, fit),
      ),
      filament: JSON.stringify((heads.length === 0 ? [printer] : heads).map(filamentKey)),
      runouts: (plateId, printAt, endsAt) =>
        headRunouts(printer, useOf(plateId), context.fullSpoolG, printAt, endsAt, densityOf),
      fits: (from, to) => !blocksOn || blocks.schedule.printFits(printer.id, from, to),
      block,
      measurement: context.measurement,
      spool: heads.length === 0 ? known(printer) : spoolsOnTools(heads, known),
      ...(heads.length === 0
        ? {}
        : {
            misfits,
            heads: heads.map((head) => ({
              tool: head.tool,
              empty: head.empty,
              spool: head.empty ? null : known(head),
            })),
          }),
      kind: JSON.stringify([
        printer.profileId,
        [...printer.tags].sort(),
        filamentId,
        printer.untracked ?? null,
        ...weights(printer),
        heads.map((head) => [
          head.tool,
          head.spool?.filamentId ?? null,
          head.untracked,
          head.empty,
          ...weights(head),
        ]),
        queueIds,
        printer.locationId,
        printer.placeId,
        printer.coolingS,
        startS,
        stretches.map((one) => [one.from.getTime(), one.to?.getTime() ?? null, one.blockIds]),
      ]),
    };
  }
}

/** What a head holds, as `DecidePrinter.filament` tells one from another. */
function filamentKey({ spool, untracked = null, empty = false }: HeadFilament) {
  const { id, filamentId, material, colour } = spool ?? {};
  return [id, filamentId, material, colour, untracked, empty];
}

/** The pauses in force as the scheduler reads them (spec 11.7). */
export function pausedOf(pauses: readonly Pause[]): Paused {
  const of = (kind: Pause['kind']) =>
    new Map(pauses.filter((one) => one.kind === kind).map((one) => [one.targetId, one.until]));
  return { queues: of('queue'), rows: of('row'), parts: of('part'), products: of('product') };
}

/** The profiles and named colours by id that the lists of printers without tracking name. */
async function listContext(
  colours: Pick<ColourRepository, 'listNamed' | 'listProfiles'>,
): Promise<{ profiles: ListProfile[]; named: ReadonlyMap<string, string> }> {
  const [profiles, named] = await Promise.all([colours.listProfiles(), colours.listNamed()]);
  return { profiles, named: new Map(named.map((colour) => [colour.id, colour.name])) };
}
