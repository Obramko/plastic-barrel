import {
  addDays,
  type BlockedStretch,
  type ColourRule,
  type ConfirmReason,
  type DecideBlock,
  type DecideInput,
  type DecideLocation,
  type DecidePlate,
  type DecidePrinter,
  effectiveSettings,
  type FarmAction,
  type FarmRuntime,
  type FilamentProfile,
  type HeldPrinter,
  type LotFilament,
  leftOutByBlock,
  localDate,
  localToInstant,
  type MeasurementNeed,
  type MeasurementSchedule,
  measurementNeedAt,
  type OrderState,
  orderAccepts,
  type Paused,
  type PlannedVisitTime,
  pauseAction,
  presenceEndOf,
  type Queue,
  type QueueRow,
  runoutPeriod,
  type SchedulerInput,
  type SchedulerPlate,
  type SchedulerPrinter,
  SETTINGS,
  type Spool,
  stretchAt,
  toolsOfSlots,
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
import type { PrintBlocks } from './print-blocks.ts';
import type { SchedulerInputs } from './scheduler-input.ts';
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
  settings: Pick<SettingsService, 'farm'>;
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
}

/**
 * The printers that wait for a person before they can start anything, and those busy until a
 * moment without one, from their state now: a printer that needs a check is free once a visit has
 * checked it; a paused print prints on from the visit that sees to it for as long as it had left
 * (its end is unknown when the printer gives no estimate); a bed measurement keeps its printer
 * until it ends.
 */
export function heldOf(
  printers: readonly Pick<SchedulerPrinter, 'id' | 'state'>[],
  now: Date,
): { held: Map<string, HeldPrinter>; busyUntil: Map<string, Date> } {
  const held = new Map<string, HeldPrinter>();
  const busyUntil = new Map<string, Date>();
  for (const { id, state } of printers) {
    if (state.kind === 'measuring') busyUntil.set(id, state.endsAt);
    else if (state.kind === 'unavailable' && state.reason === 'needs_check') {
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
  } | null;
}

/** The facts behind a snapshot's functions (spec 11.6e). */
export interface SnapshotFacts {
  printers: Map<string, PrinterFacts>;
  /** The filament each plate takes, in grams, by plate id. */
  plateGrams: Map<string, number>;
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
  return printer.queueIds
    .flatMap((queueId) => input.queues.get(queueId)?.rows ?? [])
    .filter((row) => !takesRow(printer, row))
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
  if (plate.slots.some((slot) => slot.compatibleFilamentIds === null)) {
    confirm.push('filament_unmapped');
  }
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

/** A filament profile as the list of a printer without tracking reads it. */
type ListProfile = Pick<FilamentProfile, 'id' | 'name' | 'filamentIds'>;

/**
 * The filaments each entry of a printer's list without tracking may be (untracked filament design
 * 8.1, 8.2): the Spoolman filaments linked to its profile, only those of the colours ticked when
 * some are; an entry with none left is an unknown filament. One lot per filament, so a row fits when
 * any one of them passes it.
 */
export function untrackedLots(
  entries: readonly UntrackedEntry[],
  profiles: readonly ListProfile[],
  namedOf: (filamentId: string) => string | null,
): LotFilament[] {
  return entries.flatMap((entry): LotFilament[] => {
    const linked = profiles.find((profile) => profile.id === entry.filamentProfileId)?.filamentIds;
    const ticked = new Set(entry.namedColourIds);
    const ids = (linked ?? []).filter((id) => {
      if (ticked.size === 0) return true;
      const colour = namedOf(id);
      return colour !== null && ticked.has(colour);
    });
    return ids.length === 0
      ? [{ kind: 'unknown' }]
      : ids.map((id) => ({ kind: 'filaments', filamentIds: [id] }));
  });
}

/**
 * Whether a row's colour rules take what a printer holds (spec 6.5): any one of `lots`, each tested
 * as a loaded spool's filament is; null, a spool the farm does not know, takes every row.
 */
export function takesRules(
  lots: readonly LotFilament[] | null,
  rules: Record<string, ColourRule[]>,
  world: Parameters<typeof orderAccepts>[3],
  namedOf: (filamentId: string) => string | null,
): boolean {
  if (lots === null) return true;
  return lots.some((loaded) =>
    Object.entries(rules).every(([partId, partRules]) => {
      const asked = Object.fromEntries(partRules.map((rule) => [rule.roleId, loaded]));
      return orderAccepts(
        { parts: [{ partId, margin: null, rules: partRules }] },
        partId,
        asked,
        world,
        namedOf,
      );
    }),
  );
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

/** The filament of a printer or of one of its tools, tracked or not. */
type Loaded = Pick<SchedulerPrinter, 'spool' | 'untracked'>;

/** Which slots of a plate use filament and how each is fed. */
type PlateUse = Parameters<typeof toolsOfSlots>[0];

/**
 * The filament a printer prints a plate with (untracked filament per head design 6.1, 6.2): its
 * own, or on a printer that keeps a spool per tool the one of the tool that prints the plate; null
 * when a tool the plate needs is empty. A plate several tools print goes by the active spool while
 * every one of them is tracked, and is null otherwise.
 */
export function filamentFor(
  printer: Loaded & Pick<SchedulerPrinter, 'tools'>,
  slots: PlateUse,
): Loaded | null {
  const tools = new Set(toolsOfSlots(slots).map(({ tool }) => tool));
  const used = (printer.tools ?? []).filter(({ tool }) => tools.has(tool));
  const [only] = used;
  if (only !== undefined && tools.size === 1) return only.empty ? null : only;
  return used.some(({ empty, untracked }) => empty || untracked !== null) ? null : printer;
}

/**
 * What the tools of a printer hold as a decision names them (untracked filament per head design
 * 6.3): "T0 Tabby PLA (white); T1 orange PLA", the tools with known filament only.
 */
export function spoolsOnTools(
  heads: NonNullable<SchedulerPrinter['tools']>,
  known: (loaded: Loaded) => DecidePrinter['spool'],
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
    // The printers whose finished plate waits for a person now, by location (spec 7.3a).
    const clearing = new Map<string, string[]>();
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
            clearing.set(locationId, [...(clearing.get(locationId) ?? []), printer.printerId]);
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
    // Only a printer in auto is ever `ready`: a manual one is unavailable to the scheduler.
    const chosen = whole.printers.filter((printer) =>
      asked === null ? printer.state.kind === 'ready' : asked.has(printer.id),
    );
    const players = [...new Set([...playing, ...chosen])];
    const queues = new Map<string, Queue>();
    const world = (orderId: string | null) => ({ ...shelf.world(orderId ?? ''), filaments });
    const plates = new Map(whole.plates.map((plate) => [plate.id, decidePlate(plate)]));
    const grams = new Map(whole.plates.map((plate) => [plate.id, plate.filamentG]));
    const slots = new Map(
      whole.plates.map((plate) => [
        plate.id,
        plate.slots.map((slot) => ({ slot: slot.slot, feed: slot.feed, grams: slot.filamentG })),
      ]),
    );
    const facts: SnapshotFacts = { printers: new Map(), plateGrams: grams };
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
    const auto = await Promise.all(
      players.map(async (printer) => {
        const walk = await this.#deps.queues.forPrinter(printer.id);
        const ordered = walkOrder(walk.own, walk.location, walk.ownOnly);
        for (const queue of ordered) queues.set(queue.id, queue);
        return this.#printer(printer, ordered, now, {
          world,
          shelf,
          grams,
          slots,
          colourNames,
          lists,
          facts,
          fullSpoolG,
          measurement: needOf(printer.id),
        });
      }),
    );
    const cleared = await this.#clearedAt(chosen, now);
    const decided = auto
      .filter((printer) => chosen.some((one) => one.id === printer.id))
      .map((printer) => ({ ...printer, clearedAt: cleared.get(printer.id) ?? null }));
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
        clearing: [...new Set(clearing.get(locationId) ?? [])],
        togetherS: togetherMin * 60,
      });
    }
    const printerNames = new Map(whole.printers.map((printer) => [printer.id, printer.name]));
    return {
      input: {
        now,
        printers: decided,
        queues,
        plates,
        orders: new Map(shelf.orders.map((order) => [order.id, order.state as OrderState])),
        locations,
        printerNames,
        personNames: new Map(Object.entries(whole.people).map(([id, person]) => [id, person.name])),
        paused: pausedOf(pauses),
      },
      auto,
      busy,
      waiting,
      endUnknown: occupied.endUnknown,
      ...(clearingHold === null ? {} : { clearingHold }),
      held,
      busyUntil,
      measurements,
      visitValues: {
        farmValues: whole.farmValues,
        people: whole.people,
        lastVisitAt: whole.lastVisitAt,
      },
      facts,
    };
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
      grams: Map<string, number>;
      slots: Map<string, PlateUse>;
      colourNames: ReadonlyMap<string, string>;
      /** The profiles and named colours that lists without tracking name. */
      lists: { profiles: ListProfile[]; named: ReadonlyMap<string, string> };
      facts: SnapshotFacts;
      /** The farm's weight of a full spool, for a spool whose own Spoolman does not know. */
      fullSpoolG: number;
      measurement: MeasurementNeed | null;
    },
  ): DecidePrinter {
    const { blocks } = this.#deps;
    const filamentId = printer.spool?.filamentId ?? null;
    const heads = printer.tools ?? [];
    const lotsOf = ({ spool, untracked = null }: Loaded): LotFilament[] | null => {
      if (untracked !== null) {
        return untrackedLots(untracked, context.lists.profiles, context.shelf.namedOf);
      }
      const id = spool?.filamentId ?? null;
      return id === null ? null : [{ kind: 'filaments', filamentIds: [id] }];
    };
    const loadedFor = (plateId: string) => filamentFor(printer, context.slots.get(plateId) ?? []);
    const known = ({ spool, untracked = null }: Loaded) =>
      untracked === null
        ? decideSpool(spool, context.colourNames)
        : untrackedSpool(untracked, context.lists.profiles, context.lists.named);
    const weights = ({ spool }: Loaded) => [
      spool?.remainingG ?? null,
      spool?.initialG ?? context.fullSpoolG,
    ];
    const blocksOn = blocks.featureOn();
    const stretches = blocksOn
      ? blocks.schedule.stretches(printer.id, now, new Date(now.getTime() + BLOCK_LOOK_MS))
      : [];
    const stretch = stretchAt(stretches, now);
    const block = this.#blockOf(printer, blocksOn, stretch);
    const queueIds = ordered.map((queue) => queue.id);
    const startS = printer.preheatS + printer.startMeshS;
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
      takes: (row, plateId) => {
        const loaded = loadedFor(plateId);
        if (loaded === null) return false;
        const world = context.world(row.orderId);
        return takesRules(lotsOf(loaded), row.rules, world, context.shelf.namedOf);
      },
      runout: (plateId, printAt, endsAt) => {
        const spool = loadedFor(plateId)?.spool ?? null;
        return runoutPeriod({
          printAt,
          endsAt,
          plateG: context.grams.get(plateId) ?? 0,
          remainingG: spool?.remainingG ?? null,
          wholeG: spool?.initialG ?? context.fullSpoolG,
        });
      },
      fits: (from, to) => !blocksOn || blocks.schedule.printFits(printer.id, from, to),
      block,
      measurement: context.measurement,
      spool: heads.length === 0 ? known(printer) : spoolsOnTools(heads, known),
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
