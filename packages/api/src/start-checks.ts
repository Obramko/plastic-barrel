import {
  type BedOverrun,
  bedOverrun,
  type FarmRuntime,
  loadedOn,
  objectOutlines,
  oneOffVersion,
  type PlateVersion,
  type PrinterView,
  printerBed,
  printsProfiles,
  type RunSlot,
  type SpoolmanDirectory,
  type StartRefusal,
  startRefusals,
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

/** What reading a version against a printer needs; the print routes and repeats share it. */
export interface StartCheckDeps {
  farm: FarmRuntime;
  plates: PlateRepository;
  plateFiles: PlateFileRepository;
  uploads: PlateUploadRepository;
  models: PrinterModelRepository;
  runs: PrintRunRepository;
  spoolman: SpoolmanDirectory;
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
      remainingG: spool.remainingG,
      initialG: spool.remainingG === null ? null : spool.remainingG + spool.usedG,
      source: 'spoolman',
      filamentName: filament?.name ?? null,
      vendor: filament?.vendor ?? null,
      multiColourHexes: filament?.multiColourHexes ?? null,
      multiColourKind: filament?.multiColourKind ?? null,
      comment: spool.comment ?? null,
    };
  }

  /**
   * What the printer keeps for each tool of a version: its macro variable, or the active spool for
   * the active tool when the variable is missing (spec 6.2). A printer that cannot be asked leaves
   * the rest unknown; a person confirms them.
   */
  async function toolSpools(view: PrinterView, version: PlateVersion): Promise<ToolSpool[]> {
    const macros = await Promise.resolve(deps.farm.adapter(view.id)?.toolSpools?.()).catch(
      () => undefined,
    );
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

  /** The spools a start records per tool: what a person confirmed, else what the printer keeps. */
  async function toolSlots(
    view: PrinterView,
    version: PlateVersion,
    asked: Array<{ slot: number; spoolId: string | null }> = [],
  ): Promise<{ slots: RunSlot[]; replaced: string[] }> {
    const kept = await toolSpools(view, version);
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
            ? filled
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

  return { stockSpool, toolSpools, toolSlots, versionRefusals, uploadRefusals };
}

/**
 * Whether every filament a plate prints with is on the list of a printer without tracking
 * (untracked filament design 9.1): the profile alone, whatever the colours.
 */
export function onList(
  entries: ReadonlyArray<{ filamentProfileId: string }>,
  slots: ReadonlyArray<{ filamentProfileId: string }>,
): boolean {
  const listed = new Set(entries.map((entry) => entry.filamentProfileId));
  return slots.every((slot) => listed.has(slot.filamentProfileId));
}
