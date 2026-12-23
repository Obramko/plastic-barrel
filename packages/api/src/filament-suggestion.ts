import {
  type DecideInput,
  type DecidePrinter,
  type FarmRuntime,
  listSpools,
  neededG,
  openPlates,
  type PrintRun,
  type SpoolRow,
} from '@plastic-barrel/core';
import type {
  ColourRepository,
  OrderRepository,
  PlateRepository,
  PrintRunRepository,
} from '@plastic-barrel/db';
import type { PlayerSnapshot, SnapshotOptions, TakesSpool } from './player-input.ts';
import type { PrinterControl } from './printer-control.ts';
import type { PrinterDensities } from './printer-densities.ts';
import { pausedSlot, type SpoolRowsDeps, spoolRows } from './spool-rows.ts';

/**
 * Why a spool is suggested: the slot a paused print changes to next, a plate in the printer's queues
 * that does not take what is loaded, or more of the filament that is on the printer.
 */
export type SuggestionReason = 'next_slot' | 'next_plate' | 'same_filament';

/** What a filament change starts from (filament change design, "Which spool is suggested"). */
export interface FilamentSuggestion {
  /** The head it is about, from 0. */
  tool: number;
  /** The heads that can be chosen: one when the macros name no tool. */
  tools: number[];
  /** Null when nothing says which filament is needed. */
  reason: SuggestionReason | null;
  /** The plate the filament is for; null without one. */
  plate: { id: string; name: string } | null;
  /** The filament profile of the plate's slot, for the spool list; null without one. */
  profileId: string | null;
  /** What the plate takes from `spool`, in grams, or by the slicer without one; null when unknown. */
  needsG: number | null;
  /** The spool to put in; null when no free spool suits. */
  spool: SpoolRow | null;
  /** The nozzle temperature, in °C; null when neither a print nor a file says one. */
  tempC: number | null;
}

export interface FilamentSuggestionDeps extends SpoolRowsDeps {
  farm: Pick<FarmRuntime, 'view' | 'views' | 'heldSpools'>;
  colours: SpoolRowsDeps['colours'] & Pick<ColourRepository, 'getProfile'>;
  plates: Pick<PlateRepository, 'version' | 'get'>;
  orders: Pick<OrderRepository, 'shelf'>;
  runs: Pick<PrintRunRepository, 'open' | 'lastNozzleTemps'>;
  control: Pick<PrinterControl, 'changeHeads'>;
  players: { snapshot(options: SnapshotOptions): Promise<PlayerSnapshot> };
  densities: Pick<PrinterDensities, 'on'>;
}

/** The filament needed, before a spool of it is looked for. */
interface Wanted {
  reason: SuggestionReason;
  plate: { id: string; name: string } | null;
  profileId: string | null;
  /** What the plate takes of a filament with this density on the printer; null when unknown. */
  needs: ((density: number | null) => number) | null;
  nozzleC: number | null;
  /** The spools that suit, in the order of the spool list. */
  spools: SpoolRow[];
}

/** What to put in on a printer and at which temperature; null for an unknown printer. */
export async function suggestFilament(
  deps: FilamentSuggestionDeps,
  printerId: string,
  asked?: number,
): Promise<FilamentSuggestion | null> {
  const view = deps.farm.view(printerId);
  if (view === null) return null;
  const { tools } = await deps.control.changeHeads(printerId);
  const active = view.snapshot.activeTool ?? 0;
  const paused = view.snapshot.job.state === 'paused';
  const run = paused ? await deps.runs.open(printerId) : null;
  const queued = paused ? null : await queuedPlates(deps, printerId);
  const known = view.tools ?? [];
  const needy = paused
    ? active
    : (queued?.plates.flatMap((one) => one.misfits).find((tool) => tools.includes(tool)) ??
      known.find((head) => head.empty !== null && tools.includes(head.tool))?.tool ??
      active);
  const tool = asked ?? (tools.includes(needy) ? needy : (tools[0] ?? active));

  const wanted =
    (run === null ? null : await atChange(deps, run)) ??
    (queued === null ? null : await forPlate(deps, queued, tool)) ??
    (await sameFilament(deps, known.length === 0 ? view : known.find((one) => one.tool === tool)));
  const lastC = (await deps.runs.lastNozzleTemps(printerId))[tool];
  const slotC =
    wanted?.nozzleC ?? (run === null ? null : ((await pausedSlot(deps, run))?.nozzleC ?? null));
  const temps = [lastC, slotC].filter((tempC) => tempC != null);
  const on = await deps.densities.on();
  const needs = (row: SpoolRow | null) =>
    wanted?.needs?.(row === null ? null : on(printerId, row.filament.id)) ?? null;
  const spool = wanted === null ? null : pick(wanted.spools, needs);
  return {
    tool,
    tools,
    reason: wanted?.reason ?? null,
    plate: wanted?.plate ?? null,
    profileId: wanted?.profileId ?? null,
    needsG: needs(spool),
    spool,
    tempC: temps.length === 0 ? null : Math.max(...temps),
  };
}

/** The first spool that no printer has and that holds enough; the fullest when none does. */
function pick(spools: SpoolRow[], needs: (row: SpoolRow) => number | null): SpoolRow | null {
  const free = spools.filter((row) => row.printer === null);
  const left = (row: SpoolRow) => row.remainingG ?? Number.POSITIVE_INFINITY;
  const enough = free.find((row) => left(row) >= (needs(row) ?? 0) && left(row) > 0);
  return enough ?? free.toSorted((a, b) => left(b) - left(a))[0] ?? null;
}

/** The spools of the farm in the order of the spool list, those of `profileId` or that `takes`. */
async function ordered(
  deps: FilamentSuggestionDeps,
  profileId: string | null,
  takes: ((row: SpoolRow) => boolean) | null,
): Promise<SpoolRow[]> {
  const profile = profileId === null ? null : await deps.colours.getProfile(profileId);
  const rows = await spoolRows(deps, profile);
  const { linked, other } = listSpools(takes === null ? rows : rows.filter(takes), {
    profileId,
    search: '',
    material: takes === null ? (profile?.material ?? null) : null,
    maker: null,
    colour: null,
    state: 'all',
    firstOf: null,
    limit: rows.length,
    compatibleOnly: takes === null,
  });
  return [...linked.spools, ...other.spools];
}

/** The filament of the slot a print paused at a planned change goes on with. */
async function atChange(deps: FilamentSuggestionDeps, run: PrintRun): Promise<Wanted | null> {
  if (!run.atChange) return null;
  const slot = await pausedSlot(deps, run);
  if (slot === null || slot.profileId === null || run.versionId === null) return null;
  const { colours, grams, slicerDensity } = slot;
  const spools = await ordered(deps, slot.profileId, null);
  return {
    reason: 'next_slot',
    plate: null,
    profileId: slot.profileId,
    needs: grams === null ? null : (density) => neededG(grams, slicerDensity, density),
    nozzleC: slot.nozzleC,
    spools: colours === null ? spools : spools.filter((row) => colours(row.filament.id)),
  };
}

interface QueuedPlates {
  /** Whether a plate would print with another spool on the head; null when the farm cannot say. */
  takes: TakesSpool | null;
  plates: Array<{
    row: Parameters<DecidePrinter['takes']>[0];
    plateId: string;
    versionId: string;
    /** The heads whose filament the plate does not take. */
    misfits: number[];
  }>;
}

/** The plates the printer's queues still need from it, in the order it walks them. */
async function queuedPlates(
  deps: FilamentSuggestionDeps,
  printerId: string,
): Promise<QueuedPlates | null> {
  const { input, facts } = await deps.players.snapshot({ asIfReady: [printerId] });
  const printer = input.printers.find((one) => one.id === printerId);
  if (printer === undefined) return null;
  const takes = facts?.takesSpool.get(printerId) ?? null;
  return { takes, plates: printer.queueIds.flatMap((id) => platesOf(input, printer, id)) };
}

function platesOf(
  input: DecideInput,
  printer: DecidePrinter,
  queueId: string,
): QueuedPlates['plates'] {
  const queue = input.queues.get(queueId);
  if (queue === undefined) return [];
  return openPlates(queue, printer, input).map(({ row, plateId, versionId }) => ({
    row,
    plateId,
    versionId,
    misfits: printer.misfits?.(row, plateId) ?? (printer.takes(row, plateId) ? [] : [0]),
  }));
}

/** Filament for the first queued plate that does not take what the head holds. */
async function forPlate(
  deps: FilamentSuggestionDeps,
  { takes, plates }: QueuedPlates,
  tool: number,
): Promise<Wanted | null> {
  const next = plates.find((one) => one.misfits.includes(tool));
  if (next === undefined) return null;
  const plate = await deps.plates.get(next.plateId);
  const version = await deps.plates.version(next.versionId);
  const slot = version?.slots.find((one) => one.slot === tool) ?? version?.slots[0];
  if (plate === null || slot === undefined) return null;
  return {
    reason: 'next_plate',
    plate: { id: plate.id, name: plate.name },
    profileId: slot.filamentProfileId,
    needs: (density) => neededG(slot.grams, slot.slicerDensity, density),
    nozzleC: slot.nozzleC,
    spools: await ordered(deps, slot.filamentProfileId, (row) =>
      takes === null
        ? row.link === 'linked'
        : takes(next.row, next.plateId, tool, {
            filamentId: row.filament.id,
            material: row.filament.material,
          }),
    ),
  };
}

/** More of the Spoolman filament the head holds; null when the farm knows none. */
async function sameFilament(
  deps: FilamentSuggestionDeps,
  head: { spool: { filamentId: string | null } | null } | undefined,
): Promise<Wanted | null> {
  const filamentId = head?.spool?.filamentId ?? null;
  if (filamentId === null) return null;
  return {
    reason: 'same_filament',
    plate: null,
    profileId: null,
    needs: null,
    nozzleC: null,
    spools: await ordered(deps, null, (row) => row.filament.id === filamentId),
  };
}
