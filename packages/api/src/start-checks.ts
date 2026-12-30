import {
  type BedOverrun,
  bedOverrun,
  type DensityOf,
  type FarmRuntime,
  type FilamentProfile,
  headNeedsFilament,
  headsForSlots,
  loadedOn,
  loadedSlots,
  objectOutlines,
  oneOffVersion,
  type PlateVersion,
  type PrinterView,
  printerBed,
  printsProfiles,
  type RunSlot,
  type SlotFeed,
  type SpoolmanDirectory,
  type StartRefusal,
  spoolWarnings,
  startRefusals,
  stockWeightOf,
  toolsOfSlots,
  type UntrackedEntry,
  uploadStartRefusals,
} from '@plastic-barrel/core';
import type {
  ColourRepository,
  PlateFileRepository,
  PlateRepository,
  PlateUpload,
  PlateUploadRepository,
  PrinterModelRepository,
  PrintRunRepository,
} from '@plastic-barrel/db';
import type { PrinterDensities } from './printer-densities.ts';

/** What reading a version against a printer needs; the print routes and repeats share it. */
export interface StartCheckDeps {
  farm: FarmRuntime;
  plates: PlateRepository;
  plateFiles: PlateFileRepository;
  uploads: PlateUploadRepository;
  models: PrinterModelRepository;
  runs: PrintRunRepository;
  spoolman: SpoolmanDirectory;
  /** The density a gram of each filament is counted at on each printer. */
  densities: Pick<PrinterDensities, 'on'>;
}

/**
 * Which profiles a printer prints, by the printer's own profile (IDEX spec 3.4), read once for many
 * printers: the profile itself and its model's copy and mirror profiles of the same nozzles.
 */
export async function printedProfiles(
  models: Pick<PrinterModelRepository, 'listProfiles'>,
): Promise<(profileId: string | null) => readonly string[]> {
  const profiles = await models.listProfiles();
  return (profileId) => printsProfiles(profileId, profiles);
}

/** What a start needs of a stored printer profile; null without a profile. */
export async function profileOf(deps: Pick<StartCheckDeps, 'models'>, view: PrinterView) {
  if (view.profileId === null) return null;
  const profiles = await deps.models.listProfiles();
  const profile = profiles.find((candidate) => candidate.id === view.profileId);
  if (profile === undefined) return null;
  const model = await deps.models.getModel(profile.modelId);
  const bed = profile.bed ?? model?.bed;
  if (bed === undefined || bed === null) return null;
  return {
    id: profile.id,
    prints: printsProfiles(profile.id, profiles),
    modes: Object.fromEntries(
      profiles.flatMap((other) => (other.mode === 'single' ? [] : [[other.id, other.mode]])),
    ),
    extruders: Math.max(1, profile.nozzleDiameters.length),
    bed,
    nozzleMm: profile.nozzleDiameters[0] ?? null,
  };
}

/**
 * A one-off upload's reading as a version (plain printing 5.2), each slot named by the filament
 * profile of the file's printer profile that has its name.
 */
export async function oneOffReading(
  deps: { colours: Pick<ColourRepository, 'listProfiles'> },
  upload: Pick<PlateUpload, 'id' | 'analysis' | 'proposal'>,
): Promise<PlateVersion> {
  const { profileId } = upload.proposal;
  const filaments =
    profileId === null ? [] : await deps.colours.listProfiles({ printerProfileId: profileId });
  return oneOffVersion(upload, profileId, filaments);
}

/** A refusal that needs no look at a version's objects. */
export function noVersion(refusal: StartRefusal) {
  return { refusals: [refusal], bedOverrun: null };
}

/** Whether a version's slots are fed by tools of their own (M2b spec 6.2). */
export function severalTools(version: Pick<PlateVersion, 'slots'>): boolean {
  return version.slots.filter((slot) => slot.feed === 'tool').length > 1;
}

/**
 * Whether a start names a spool per tool: for a version several tools print, and for one of a
 * single slot on a printer that keeps a spool per tool (untracked filament per head design 5).
 */
export function startsPerTool(view: PrinterView, version: Pick<PlateVersion, 'slots'>): boolean {
  if (severalTools(version)) return true;
  return (view.tools ?? []).length > 0 && version.slots.length === 1;
}

export type ToolSpool = {
  slot: number;
  spool: PrinterView['spool'];
  from: 'macro' | 'active' | null;
  /** What may be on a tool without tracking; null while it is tracked. */
  untracked: UntrackedEntry[] | null;
  /** Whether a person said nothing is on the tool. */
  empty: boolean;
};

/**
 * The spool known for each slot of a version: every tool's on several tools, else the printer's
 * loaded spool for the first slot alone.
 */
export function spoolsBySlot(
  view: PrinterView,
  version: Pick<PlateVersion, 'slots'>,
  tools: ToolSpool[],
): Map<number, NonNullable<PrinterView['spool']>> {
  return new Map(
    tools.length > 0
      ? tools.flatMap(({ slot, spool }) => (spool === null ? [] : [[slot, spool] as const]))
      : view.spool === null
        ? []
        : [[version.slots[0]?.slot ?? 0, view.spool] as const],
  );
}

const NO_MARK = { untracked: null, empty: null };

/** The reading of spools and versions that starts and repeats share (M2b spec 5, M2c spec 6). */
export function startChecks(deps: StartCheckDeps) {
  /** A spool of the farm's Spoolman as a printer's view shows one; null when it is not listed. */
  async function stockSpool(spoolId: string): Promise<PrinterView['spool']> {
    const [spools, filaments] = await Promise.all([
      deps.spoolman.spools(),
      deps.spoolman.filaments(),
    ]);
    const spool = spools?.find((candidate) => candidate.id === spoolId);
    if (spool === undefined) return null;
    const filament = filaments?.find((candidate) => candidate.id === spool.filamentId);
    return {
      id: spool.id,
      filamentId: spool.filamentId,
      material: filament?.material ?? '',
      colour: filament?.colourHex?.slice(1).toUpperCase() ?? '',
      ...stockWeightOf(spool),
      source: 'spoolman',
      filamentName: filament?.name ?? null,
      vendor: filament?.vendor ?? null,
      multiColourHexes: filament?.multiColourHexes ?? null,
      multiColourKind: filament?.multiColourKind ?? null,
      comment: spool.comment ?? null,
    };
  }

  /**
   * What the printer keeps for each tool of a version: the spool on the tool, or the active spool for
   * the active tool when the farm knows none (spec 6.2). A printer that cannot be asked leaves the
   * rest unknown; a person confirms them.
   */
  async function toolSpools(view: PrinterView, version: PlateVersion): Promise<ToolSpool[]> {
    const macros = await deps.farm.toolSpools(view.id);
    const activeTool = view.snapshot.activeTool ?? 0;
    return Promise.all(
      version.slots.map(async ({ slot }): Promise<ToolSpool> => {
        const { untracked, empty } = (view.tools ?? []).length > 0 ? loadedOn(view, slot) : NO_MARK;
        if (untracked !== null || empty !== null) {
          const entries = untracked?.entries ?? null;
          return { slot, spool: null, from: null, untracked: entries, empty: empty !== null };
        }
        const tracked = { slot, untracked: null, empty: false };
        const macro = macros?.[slot] ?? null;
        if (macro !== null) return { ...tracked, spool: await stockSpool(macro), from: 'macro' };
        // The active spool may be another tool's, left active by the last tool change.
        const others = Object.values(macros ?? {}).some((id) => id === view.spool?.id);
        if (slot === activeTool && view.spool !== null && !others) {
          return { ...tracked, spool: view.spool, from: 'active' };
        }
        return { ...tracked, spool: null, from: null };
      }),
    );
  }

  /**
   * The spools a start records per tool: what a person confirmed, else what the printer keeps for a
   * tool the file prints with. A slot it uses no filament of records none.
   */
  async function toolSlots(
    view: PrinterView,
    version: PlateVersion,
    asked: Array<{ slot: number; spoolId: string | null }> = [],
  ): Promise<{ slots: RunSlot[]; replaced: string[] }> {
    const kept = await toolSpools(view, version);
    const used = new Set(toolsOfSlots(version.slots).map(({ slot }) => slot.slot));
    const replaced = kept.flatMap(({ slot, spool: filled, from }) => {
      const answer = asked.find((candidate) => candidate.slot === slot);
      const swapped = answer !== undefined && answer.spoolId !== filled?.id;
      return swapped && from === 'macro' && filled?.id != null ? [filled.id] : [];
    });
    const slots = await Promise.all(
      kept.map(async ({ slot, spool: filled }): Promise<RunSlot> => {
        const answer = asked.find((candidate) => candidate.slot === slot);
        const spool =
          answer === undefined
            ? used.has(slot)
              ? filled
              : null
            : answer.spoolId === null
              ? null
              : await stockSpool(answer.spoolId);
        const unknown = { slot, spoolId: null, filamentId: null, manual: null };
        if (spool === null) return { ...unknown, spoolId: answer?.spoolId ?? null };
        if (spool.source === 'manual') {
          const { material, colour, remainingG, initialG } = spool;
          return { ...unknown, manual: { material, colour, remainingG, initialG } };
        }
        return { slot, spoolId: spool.id, filamentId: spool.filamentId, manual: null };
      }),
    );
    return { slots, replaced };
  }

  /** The refusals of a version on a printer; the printer's own state is `printerRefusals`. */
  async function versionRefusals(
    view: PrinterView,
    versionId: string,
    ignoreStrayHeat = false,
  ): Promise<{ refusals: StartRefusal[]; bedOverrun: BedOverrun | null }> {
    const version = await deps.plates.version(versionId);
    const plate = version === null ? null : await deps.plates.get(version.plateId);
    if (version === null || plate === null) return noVersion('no_file');
    const [objects, upload, profile, open] = await Promise.all([
      deps.plateFiles.objects(versionId),
      deps.uploads.byVersion(versionId),
      profileOf(deps, view),
      deps.runs.open(view.id),
    ]);
    const refusals = startRefusals({
      view,
      profile,
      version: {
        plateProfileId: plate.printerProfileId,
        hasFile: version.hasFile,
        slots: version.slots,
        objects,
        idexMode: upload?.analysis.idexMode ?? null,
      },
      openRun: open !== null,
      ignoreStrayHeat,
    });
    const overrun =
      profile === null
        ? null
        : bedOverrun(objectOutlines(objects), printerBed(profile.bed, view.snapshot.axisLimits));
    return { refusals, bedOverrun: overrun };
  }

  /**
   * The refusals of a one-off upload on a printer (plain printing 2.3, 2.4) and how far its objects
   * pass the bed. A file sliced for another profile than the one it came for counts as one of no
   * known profile, so it starts nowhere until someone links it.
   */
  async function uploadRefusals(
    view: PrinterView,
    upload: Pick<PlateUpload, 'analysis' | 'proposal'>,
    ignoreStrayHeat = false,
  ): Promise<{ refusals: StartRefusal[]; bedOverrun: BedOverrun | null }> {
    const { analysis, proposal } = upload;
    const [profile, open] = await Promise.all([profileOf(deps, view), deps.runs.open(view.id)]);
    const refusals = uploadStartRefusals({
      view,
      profile,
      upload: {
        profileId: proposal.mismatch === null ? proposal.profileId : null,
        slots: analysis.slots,
        objects: analysis.objects,
        idexMode: analysis.idexMode,
        pauseChanges: analysis.pauseChanges,
      },
      openRun: open !== null,
      ignoreStrayHeat,
    });
    const overrun =
      profile === null
        ? null
        : bedOverrun(
            objectOutlines(analysis.objects),
            printerBed(profile.bed, view.snapshot.axisLimits),
          );
    return { refusals, bedOverrun: overrun };
  }

  /** The density a gram of each filament is counted at on a printer now. */
  async function densityOn(printerId: string): Promise<DensityOf> {
    const on = await deps.densities.on();
    return (filamentId) => on(printerId, filamentId);
  }

  return { densityOn, stockSpool, toolSpools, toolSlots, versionRefusals, uploadRefusals };
}

/**
 * Whether every filament a plate prints with is on the list of a printer without tracking
 * (untracked filament design 9.1): the profile alone, whatever the colours.
 */
function onList(
  entries: ReadonlyArray<{ filamentProfileId: string }>,
  slots: ReadonlyArray<{ filamentProfileId: string }>,
): boolean {
  const listed = new Set(entries.map((entry) => entry.filamentProfileId));
  return slots.every((slot) => listed.has(slot.filamentProfileId));
}

/**
 * The slot each head of a print begins with, and what the head holds (untracked filament per head
 * design 10.7): one per tool, and on a printer of one filament the first slot alone. Filament a
 * print changes to at a pause is not on the printer yet.
 */
export function headStarts<S extends { slot: number; grams: number; feed?: SlotFeed }>(
  printer: PrinterView,
  slots: readonly S[],
): Array<{ tool: number | null; holds: Pick<PrinterView, 'spool' | 'untracked'>; slot: S }> {
  const used = toolsOfSlots(slots);
  return headsForSlots(printer, slots).flatMap(({ tool, holds }) => {
    const first = used.find((one) => tool === null || one.tool === tool);
    return first === undefined ? [] : [{ tool, holds, slot: first.slot }];
  });
}

/** What stops a start because of one head's filament; `tool` is null on a printer of one filament. */
export interface HeadReasons {
  tool: number | null;
  reasons: string[];
}

/** A slot whose spool may run short, and the head that prints it. */
export interface ShortSlot {
  tool: number | null;
  slot: number;
}

/**
 * What the filament on the printer says against a start nobody watches, head by head (untracked
 * filament per head design 10.6): `no_filament`, `not_on_list`, `spool_unknown` or a spool warning.
 * Heads with nothing against the start are left out. Slots whose spool may run short are named in
 * `short` alone, since the runout advice decides about them. `spools` holds the spool each head
 * begins with, by slot. `densityOf` gives the density a gram of a filament has on the printer. A plate for several tools on a printer that keeps one spool needs a person
 * (`several_tools`).
 */
export function filamentReasons(
  printer: PrinterView,
  version: Pick<PlateVersion, 'slots'>,
  profiles: FilamentProfile[],
  densityOf?: DensityOf,
): {
  heads: HeadReasons[];
  short: ShortSlot[];
  spools: Map<number, NonNullable<PrinterView['spool']>>;
} {
  const spools = new Map<number, NonNullable<PrinterView['spool']>>();
  const short: ShortSlot[] = [];
  const used = toolsOfSlots(version.slots);
  const heads = headsForSlots(printer, version.slots);
  if (heads.some(({ tool }) => tool === null) && new Set(used.map(({ tool }) => tool)).size > 1) {
    return { heads: [{ tool: null, reasons: ['several_tools'] }], short, spools };
  }
  const found = heads.map(({ tool, holds }): HeadReasons => {
    const slots = used.filter((one) => tool === null || one.tool === tool).map(({ slot }) => slot);
    const empty = tool === null ? (holds.empty ?? null) !== null : headNeedsFilament(printer, tool);
    if (empty) return { tool, reasons: ['no_filament'] };
    const untracked = holds.untracked ?? null;
    // Its colour and weight are nobody's to check (untracked filament design 9.1).
    if (untracked !== null) {
      return { tool, reasons: onList(untracked.entries, slots) ? [] : ['not_on_list'] };
    }
    const [first] = slots;
    if (holds.spool === null || first === undefined) return { tool, reasons: ['spool_unknown'] };
    spools.set(first.slot, holds.spool);
    const warnings = spoolWarnings({
      slots,
      spools,
      profiles,
      ...(densityOf === undefined ? {} : { densityOf }),
    });
    if (warnings.some(({ kind }) => kind === 'may_run_short')) {
      short.push({ tool, slot: first.slot });
    }
    const reasons = warnings.map(({ kind }) => kind).filter((kind) => kind !== 'may_run_short');
    return { tool, reasons };
  });
  return { heads: found.filter(({ reasons }) => reasons.length > 0), short, spools };
}

/** The heads with `may_run_short` added to those of the short slots. */
export function withShort(heads: HeadReasons[], short: readonly ShortSlot[]): HeadReasons[] {
  return short.reduce<HeadReasons[]>((all, { tool }) => {
    const known = all.find((head) => head.tool === tool)?.reasons ?? [];
    const head = { tool, reasons: [...known, 'may_run_short'] };
    return [...all.filter((other) => other.tool !== tool), head].sort(
      (a, b) => (a.tool ?? 0) - (b.tool ?? 0),
    );
  }, heads);
}

/** The heads a start that did not go names beside its plain codes; none on a printer of one filament. */
export type ToolReasons = { tools?: Array<{ tool: number; reasons: string[] }> };

export function toolReasons(heads: readonly HeadReasons[]): ToolReasons {
  const tools = heads.flatMap(({ tool, reasons }) => (tool === null ? [] : [{ tool, reasons }]));
  return tools.length === 0 ? {} : { tools };
}

/** The codes of a notification, a head's own with its number: `not_on_list@1`. */
export function notifiedReasons(
  reasons: readonly string[],
  tools: ToolReasons['tools'] = [],
): string[] {
  return reasons.flatMap((reason) => {
    const about = tools.filter((head) => head.reasons.includes(reason));
    return about.length === 0 ? [reason] : about.map(({ tool }) => `${reason}@${tool}`);
  });
}

/** A spool a start puts on a tool; `marked` as `spoolsToPut` tells it. */
export interface SpoolToPut {
  tool: number;
  spoolId: string;
  marked: boolean;
}

/**
 * The spools a start puts on tools before the print: those a person picked for a tool the file prints
 * with that holds another one or none (untracked filament per head design 5.4). `marked` tells a
 * tool that is empty or without tracking, whose mark only a spool on it ends. Any other keeps what it
 * holds when the spool is named for several tools: putting it on one takes it off the other.
 */
export function spoolsToPut(
  view: PrinterView,
  version: Pick<PlateVersion, 'slots'>,
  asked: ReadonlyArray<{ slot: number; spoolId: string | null }>,
): SpoolToPut[] {
  if ((view.tools ?? []).length === 0) return [];
  const used = new Set(toolsOfSlots(version.slots).map(({ tool }) => tool));
  return asked.flatMap(({ slot: tool, spoolId }): SpoolToPut[] => {
    if (spoolId === null) return [];
    const { spool, untracked, empty } = loadedOn(view, tool);
    const marked = untracked !== null || empty !== null;
    if (marked) return [{ tool, spoolId, marked }];
    const once = asked.filter((other) => other.spoolId === spoolId).length === 1;
    return used.has(tool) && once && spool?.id !== spoolId ? [{ tool, spoolId, marked }] : [];
  });
}

/**
 * The spools a run of a print started at the printer records (untracked filament per head design
 * 10.9): each head's own for the slot it begins with, the others unknown.
 */
export function slotsAsLoaded(view: PrinterView, version: Pick<PlateVersion, 'slots'>): RunSlot[] {
  const heads = headStarts(view, version.slots);
  if (heads[0]?.tool == null) return loadedSlots(view.spool, version.slots.length);
  return loadedSlots(null, version.slots.length).map((unknown) => {
    const head = heads.find(({ slot }) => slot.slot === unknown.slot);
    const [loaded = unknown] = head === undefined ? [] : loadedSlots(head.holds.spool, 1);
    return { ...loaded, slot: unknown.slot };
  });
}
