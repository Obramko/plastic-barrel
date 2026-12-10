/**
 * What moved a spool onto or off a printer's tool: the printer reported it (`printer`), a person
 * picked the spool or entered the filament by hand (`picked`), "spool replaced" picked it
 * (`replaced`), the spool was taken to another printer (`taken`), the printer was archived
 * (`archived`), a person unlinked the spool, leaving the printer empty or with filament the farm does
 * not track (`unlinked`), or the stretch was built from the printer's own job history (`history`),
 * which knows only the first and the last job with the spool.
 */
export type SpoolChangeCause =
  | 'printer'
  | 'picked'
  | 'replaced'
  | 'taken'
  | 'archived'
  | 'unlinked'
  | 'history';

/** A Spoolman spool on a tool, with its filament when known. */
export interface SpoolmanSpoolOnTool {
  id: string;
  filamentId: string | null;
}

/** A filament a person entered by hand, without a Spoolman spool. */
export interface FilamentByHand {
  material: string;
  colour: string;
}

/**
 * One line of what a person said is loaded on a printer without tracking: a filament profile and the
 * farm's named colours it may be in; none means any colour of the profile.
 */
export interface UntrackedEntry {
  filamentProfileId: string;
  namedColourIds: string[];
}

/** Filament Spoolman does not track, as the list a person gave of what may be loaded. */
export interface UntrackedOnTool {
  untracked: UntrackedEntry[];
}

/** What one tool of a printer holds now; `tool` null is the active spool of a printer without tools. */
export interface LoadedSpool {
  tool: number | null;
  /**
   * The Spoolman spool, the filament entered by hand, or filament without tracking; null when the
   * tool holds none.
   */
  spool: SpoolmanSpoolOnTool | FilamentByHand | UntrackedOnTool | null;
}

/** A stretch of time one spool sat on one tool of a printer. */
export interface SpoolStretch {
  id: string;
  printerId: string;
  /**
   * The tool, from 0; null for the active spool of a printer without tools, and for a stretch from
   * the printer's job history, which does not say the tool.
   */
  tool: number | null;
  /** The Spoolman spool; null for a filament entered by hand. */
  spoolId: string | null;
  /** Spoolman's id of the spool's filament when it was loaded; null when it was not known. */
  filamentId: string | null;
  /** The filament entered by hand; null otherwise. */
  manual: FilamentByHand | null;
  /** What a person said is loaded without tracking, as last saved; null otherwise. */
  untracked: UntrackedEntry[] | null;
  loadedAt: Date;
  loadedBy: SpoolChangeCause;
  /** When the spool left the tool; null while it is still on it. */
  unloadedAt: Date | null;
  unloadedBy: SpoolChangeCause | null;
}

/** A job from a printer's own history, with the Spoolman spools set while it ran. */
export interface JobWithSpools {
  startedAt: Date;
  /** Null when the printer never saw the job end. */
  endedAt: Date | null;
  /** How long it printed, in seconds; null when unknown. */
  printedS: number | null;
  /** Null when the history does not say. */
  spoolIds: readonly string[] | null;
}

/** A stretch built from a printer's job history: the first and the last job with the spool. */
export interface PastStretch {
  spoolId: string;
  loadedAt: Date;
  unloadedAt: Date;
}

/**
 * Builds the stretches of a printer's past from its job history (F161): each run of jobs, in the
 * order they began, that name the same one spool is a stretch from the start of the first to the end
 * of the last. A job with no spool, several or none known breaks the run. A job that ended unseen
 * counts to its start plus the time it printed. Only jobs that began before `before`, the printer's
 * first live stretch, count; a stretch ends no later than the next job's start and `before`.
 */
export function stretchesFromJobs(
  jobs: readonly JobWithSpools[],
  before: Date | null,
): PastStretch[] {
  const sorted = jobs
    .filter((job) => before === null || job.startedAt < before)
    .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
  const stretches: PastStretch[] = [];
  let open: PastStretch | null = null;
  sorted.forEach((job, index) => {
    const spoolId = job.spoolIds?.length === 1 ? job.spoolIds[0] : undefined;
    const ends = [
      job.endedAt?.getTime() ?? job.startedAt.getTime() + (job.printedS ?? 0) * 1000,
      sorted[index + 1]?.startedAt.getTime() ?? Number.POSITIVE_INFINITY,
      before?.getTime() ?? Number.POSITIVE_INFINITY,
    ];
    const end = new Date(Math.max(job.startedAt.getTime(), Math.min(...ends)));
    if (spoolId === undefined) {
      open = null;
    } else if (open?.spoolId === spoolId) {
      open.unloadedAt = end;
    } else {
      open = { spoolId, loadedAt: job.startedAt, unloadedAt: end };
      stretches.push(open);
    }
  });
  return stretches;
}
