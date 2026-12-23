import type { ManualFilament } from '../farm.ts';
import type { ConnectionState, HeaterReading, JobSnapshot } from '../printer.ts';
import type { LotFilament } from '../production/colour-rules.ts';
import { type PlateVersion, type RoleSlot, versionPrintS } from '../production/plates.ts';
import type { Spool } from '../spools.ts';
import type { SlotFeed } from './gcode-read.ts';
import type { RunDetails } from './outcome.ts';
import type { RunLoop } from './repeat.ts';

export type RunState =
  | 'waiting_for_power'
  | 'uploading'
  | 'preheating'
  | 'starting'
  | 'printing'
  | 'paused'
  | 'ended'
  | 'unclear';

export type RunOutcome = 'complete' | 'cancelled' | 'error';

/** Who began a print: the manager, a client of the printer on a known file, or a file unknown. */
export type RunSource = 'manager' | 'printer' | 'external';

/** What a run began with in one slot of its version (spec 4.2). */
export interface RunSlot {
  slot: number;
  spoolId: string | null;
  filamentId: string | null;
  manual: ManualFilament | null;
}

/** A slot's spool changed during the print (spec 4.2). */
export interface RunSpoolChange {
  slot: number;
  at: Date;
  spoolId: string | null;
  filamentId: string | null;
  manual: ManualFilament | null;
}

/** A person's decisions against the farm's limits, kept on the run (spec 5.6). */
export interface RunOverrides {
  block: { id: string; note: string } | null;
  overBudget: boolean;
  /** A person started over heat with nothing behind it; absent on runs from before it existed. */
  strayHeat?: boolean;
  /**
   * A person started on a printer out of service, which stays so (start in repair spec 2); absent on
   * runs from before it existed and on starts in service.
   */
  inRepair?: boolean;
  /**
   * Spools the printer's tool macros named that a person replaced at the start. A macro still sets
   * them active at a tool change, and that is no change of spool.
   */
  replacedSpools?: string[];
}

/** One print on one printer (spec 4.1). A one-off print has a path, no version and no allocation. */
export interface PrintRun {
  id: string;
  printerId: string | null;
  printerName: string;
  versionId: string | null;
  /** The one-off upload a run with no version prints (plain printing 5.1); absent for any other run. */
  uploadId?: string;
  /** The queue row the run started from (scheduler rethink spec 8.4); absent for none. */
  rowId?: string;
  source: RunSource;
  startedBy: string | null;
  path: string | null;
  jobId: string | null;
  state: RunState;
  outcome: RunOutcome | null;
  reason: string | null;
  yields: Record<string, number>;
  allocation: AllocationLine[];
  slots: RunSlot[];
  spoolChanges: RunSpoolChange[];
  /** How many filament changes at a pause the print went past (spec 6.1). */
  changesPassed: number;
  /** Whether the print waits at the next of those changes; a pause for another cause does not. */
  atChange: boolean;
  overrides: RunOverrides;
  /** How many of each part (by part id) a person said failed; a part with no entry has none. */
  rejects: Record<string, number>;
  /** Why its parts were rejected, one of the farm's reasons (reject reasons spec 2); absent for none. */
  rejectReasonId?: string;
  /** Names of the objects the printer skipped; null until it reports any. */
  excludedObjects: string[] | null;
  /** Its place in a file that repeats its plate; absent for any other file. */
  loop?: RunLoop;
  /** Why the run still waits for a person's numbers, or null. */
  details: RunDetails | null;
  /**
   * How long the printer printed the job, in seconds, pauses left out (Moonraker's
   * `print_duration`); kept when the run ends complete, null when unknown or for any other end.
   */
  printedS: number | null;
  /** How long the job held each nozzle target while it printed (notifications plan R26). */
  nozzleTargets: NozzleTargets;
  reachedAt: Partial<Record<RunState, Date>>;
  settledAt: Date | null;
  createdAt: Date;
}

/**
 * The seconds a job held each nozzle target while it printed, by tool number and target in °C, both
 * as strings: `{ "0": { "215": 600, "230": 3600 } }` (notifications plan R26).
 */
export type NozzleTargets = Record<string, Record<string, number>>;

/** The tool a heater heats: 0 for `extruder`, N for `extruderN`; null for any other heater. */
export function toolOfHeater(id: string): number | null {
  const match = /^extruder(\d*)$/.exec(id);
  if (match === null) return null;
  return match[1] === '' ? 0 : Number(match[1]);
}

/**
 * Counts how long a job holds each nozzle target. Each snapshot closes the time since the one
 * before: while the job printed then, that time goes to the targets it showed then. Time after a
 * snapshot that did not print, such as a pause, counts for nothing.
 */
export class HeldTargets {
  readonly #counts: NozzleTargets;
  #last: { at: Date; targets: Array<[string, string]> } | null = null;

  /** `counts` is what was counted before, such as the run's written count after a restart. */
  constructor(counts: NozzleTargets) {
    this.#counts = structuredClone(counts);
  }

  seen(at: Date, printing: boolean, heaters: readonly HeaterReading[]): void {
    const last = this.#last;
    if (last !== null) {
      const seconds = (at.getTime() - last.at.getTime()) / 1000;
      if (seconds > 0) {
        for (const [tool, target] of last.targets) {
          const byTarget = this.#counts[tool] ?? {};
          byTarget[target] = (byTarget[target] ?? 0) + seconds;
          this.#counts[tool] = byTarget;
        }
      }
    }
    this.#last = printing
      ? {
          at,
          targets: heaters.flatMap((heater): Array<[string, string]> => {
            const tool = toolOfHeater(heater.id);
            return tool === null ? [] : [[String(tool), String(Math.round(heater.target))]];
          }),
        }
      : null;
  }

  get counts(): NozzleTargets {
    return structuredClone(this.#counts);
  }
}

/**
 * The nozzle target a run's tool held longest while it printed, in °C; the higher one on a tie.
 * Null when nothing was counted. A target of 0 is a nozzle switched off and never counts.
 */
export function longestTarget(run: Pick<PrintRun, 'nozzleTargets'>, tool: number): number | null {
  let best: { targetC: number; seconds: number } | null = null;
  for (const [target, seconds] of Object.entries(run.nozzleTargets[String(tool)] ?? {})) {
    const targetC = Number(target);
    if (!(targetC > 0) || seconds <= 0) continue;
    if (
      best === null ||
      seconds > best.seconds ||
      (seconds === best.seconds && targetC > best.targetC)
    ) {
      best = { targetC, seconds };
    }
  }
  return best?.targetC ?? null;
}

/** Where a run moves next. */
export interface RunStep {
  state: RunState;
  outcome?: RunOutcome;
  reason?: string;
}

/**
 * How long a printer's job history may keep failing, or a start stay unclear while the printer is
 * online, before the manager stops waiting for the history: the live state then ends the run, and
 * a person is asked what happened.
 */
export const HISTORY_GIVE_UP_MS = 5 * 60_000;

/**
 * What a printer's job says about its open run; null when it says nothing new. A printer that is away
 * says nothing. A finished job ends a run only once the run printed: `print_stats` keeps the last job,
 * which may be the same file printed before. A run that has not printed yet starts printing on a job
 * of its file that prints or is paused.
 */
export function followJob(
  run: PrintRun,
  job: JobSnapshot,
  connection: ConnectionState,
): RunStep | null {
  if (connection !== 'online') return null;
  const ours = job.filename === run.path;
  if (run.state === 'starting' || run.state === 'unclear') {
    // A job of its file that is already paused began too: the tracker may first see it after a
    // pause right at the start. The run prints first, so its pause is entered as any other.
    return (job.state === 'printing' || job.state === 'paused') && ours
      ? { state: 'printing' }
      : null;
  }
  if (run.state !== 'printing' && run.state !== 'paused') return null;
  if (job.state === 'standby') {
    return { state: 'ended', outcome: 'error', reason: 'the printer stopped printing' };
  }
  if (!ours) {
    return job.state === 'printing'
      ? { state: 'ended', outcome: 'error', reason: 'another print replaced it' }
      : null;
  }
  if (job.state === 'printing' || job.state === 'paused') {
    return job.state === run.state ? null : { state: job.state };
  }
  if (job.state === 'error' && job.message !== null) {
    return { state: 'ended', outcome: 'error', reason: job.message };
  }
  return { state: 'ended', outcome: job.state };
}

/** What a version says about its filament changes at a pause (spec 2.2). */
export interface PauseChangePlan {
  slots: Array<{ slot: number; feed?: SlotFeed }>;
  pauseChanges: Array<{
    toSlot: number | null;
    share: number | null;
    /** Where the change stands in the file, from 0 to 1; missing on files read before it was kept. */
    position?: number | null;
  }>;
}

/**
 * How far from its place a pause still counts as the change, without the change's place in the file:
 * the job's time against the slicer's estimate, which is off by a share of the job and by more the
 * later the change is.
 */
const TIME_MARGIN = 0.1;
const TIME_LAG = 0.25;
/** How far from the change's place in the file a pause still counts as it. */
const FILE_MARGIN = 0.005;

/** The slot a change leads to: the one the file names, else the next one. */
function changeSlot(plan: PauseChangePlan, index: number): number {
  const named = plan.pauseChanges[index]?.toSlot ?? null;
  return named ?? Math.min(index + 1, Math.max(0, plan.slots.length - 1));
}

/**
 * How far a job is, as the share of its time the file's `M73` lines count in (M2b plan R3); by the
 * file position, which runs ahead or behind the time, when the job's time is not known.
 */
function jobShare(job: JobSnapshot): number | null {
  const { printDurationS, estimatedTotalS, progress } = job;
  if (printDurationS !== null && estimatedTotalS !== null && estimatedTotalS > 0) {
    return Math.min(1, printDurationS / estimatedTotalS);
  }
  return progress;
}

/** The change a job stands at by its place in the file; undefined when the file says no place. */
function changeInFile(plan: PauseChangePlan, progress: number): number | null | undefined {
  const known = plan.pauseChanges.some((change) => (change.position ?? null) !== null);
  if (!known) return undefined;
  const index = plan.pauseChanges.findIndex(
    ({ position }) =>
      position !== null && position !== undefined && Math.abs(progress - position) <= FILE_MARGIN,
  );
  return index === -1 ? null : index;
}

/** Whether a job's time lies around a change's, from the slicer's estimate (M2b plan R3). */
function nearInTime(share: number, changeShare: number): boolean {
  const reach = Math.max(TIME_MARGIN, changeShare * TIME_LAG);
  return Math.abs(share - changeShare) <= reach;
}

/**
 * The filament change a paused job has reached, or null for any other pause (spec 6.1): a runout or
 * a jam stays what it is. Klipper stops at the change's line, so a file that says where its changes
 * are decides by the job's place in it, whatever the run counted. Otherwise the next change the run
 * has not passed counts while the job's time lies around it, and without timing any pause does.
 */
export function pauseChangeAt(
  run: Pick<PrintRun, 'changesPassed'>,
  plan: PauseChangePlan,
  job: JobSnapshot,
): { index: number; toSlot: number } | null {
  if (job.state !== 'paused' || job.pauseCause !== null) return null;
  if (job.progress !== null) {
    const inFile = changeInFile(plan, job.progress);
    if (inFile === null) return null;
    if (inFile !== undefined) return { index: inFile, toSlot: changeSlot(plan, inFile) };
  }
  const index = run.changesPassed;
  const change = plan.pauseChanges[index];
  if (change === undefined) return null;
  const share = jobShare(job);
  if (change.share !== null && share !== null && !nearInTime(share, change.share)) return null;
  return { index, toSlot: changeSlot(plan, index) };
}

/** The slot the run's next filament change leads to. */
export function nextChangeSlot(
  run: Pick<PrintRun, 'changesPassed'>,
  plan: PauseChangePlan,
): number {
  return changeSlot(plan, run.changesPassed);
}

/**
 * The slot printing now (spec 4.2): on several tools the one the toolhead has, otherwise the one the
 * filament changes passed lead to.
 */
export function printingSlot(
  run: Pick<PrintRun, 'changesPassed'>,
  plan: PauseChangePlan,
  activeTool: number | null = null,
): number {
  if (plan.slots.filter((slot) => slot.feed === 'tool').length > 1) return activeTool ?? 0;
  return run.changesPassed === 0 ? 0 : changeSlot(plan, run.changesPassed - 1);
}

/** The spool each slot has by now: the last it changed to, else the one it began with. */
export function currentSpools(run: Pick<PrintRun, 'slots' | 'spoolChanges'>): string[] {
  const spools = run.slots.flatMap(({ slot, spoolId }) => {
    const last = run.spoolChanges.filter((change) => change.slot === slot).at(-1);
    const current = last === undefined ? spoolId : last.spoolId;
    return current === null ? [] : [current];
  });
  return [...new Set(spools)];
}

/**
 * The spools a run keeps on its printer beside the active one: those of its tools. A run of one tool
 * or with changes at a pause holds none: at a change the old spool comes off the printer.
 */
export function heldSpools(
  run: Pick<PrintRun, 'slots' | 'spoolChanges'>,
  plan: Pick<PauseChangePlan, 'slots'>,
): string[] {
  const tools = plan.slots.filter((slot) => slot.feed === 'tool').length;
  return tools > 1 ? currentSpools(run) : [];
}

/**
 * What a run records for its slots from the filament loaded: the first slot prints it, the others
 * are unknown until a person says.
 */
export function loadedSlots(spool: Spool | null, count: number): RunSlot[] {
  const unknown = { spoolId: null, filamentId: null, manual: null };
  return Array.from({ length: Math.max(1, count) }, (_, slot) => {
    if (slot > 0 || spool === null) return { slot, ...unknown };
    if (spool.source === 'manual') {
      const { material, colour, remainingG, initialG } = spool;
      return { slot, ...unknown, manual: { material, colour, remainingG, initialG } };
    }
    return { slot, spoolId: spool.id, filamentId: spool.filamentId, manual: null };
  });
}

/**
 * One line of a run's allocation: how many of a part it prints for an order, or for none: the order
 * of the queue row the run prints for, if the row has one.
 */
export interface AllocationLine {
  orderId: string | null;
  partId: string;
  count: number;
}

/** Every part a print yields, for no order. */
export function yieldLines(yields: Record<string, number>): AllocationLine[] {
  return Object.entries(yields).map(([partId, count]) => ({ orderId: null, partId, count }));
}

/** What a run's end estimate counts on top of the print itself, in seconds. */
export interface StartTimes {
  preheatS: number;
  startMeshS: number;
}

/**
 * When a run that is not printing yet should end (spec 11.1, item 2): now, what is left of the
 * heat-up, the start mesh and the print. Waiting for power and uploading count the whole heat-up,
 * pre-heating what is left of it, from `starting` on none. The print takes the version's time from
 * its finished prints when it has one, else the slicer's. A version with neither gives an invalid
 * `Date`, which the rounds and the forecast read as "end unknown".
 */
export function estimateEndsAt(
  run: Pick<PrintRun, 'state' | 'reachedAt'>,
  version: Pick<PlateVersion, 'durationS' | 'historyS'>,
  times: StartTimes,
  now: Date,
): Date {
  const printS = versionPrintS(version);
  if (printS === null) return new Date(Number.NaN);
  const heatS = heatLeftS(run, times.preheatS, now);
  return new Date(now.getTime() + (heatS + times.startMeshS + printS) * 1000);
}

function heatLeftS(
  run: Pick<PrintRun, 'state' | 'reachedAt'>,
  preheatS: number,
  now: Date,
): number {
  if (run.state === 'waiting_for_power' || run.state === 'uploading') return preheatS;
  if (run.state !== 'preheating') return 0;
  const since = run.reachedAt.preheating ?? now;
  return Math.max(0, preheatS - (now.getTime() - since.getTime()) / 1000);
}

/**
 * The filament of each role of each part a run printed (spec 4.2): the filament its slot began with
 * and those it changed to; unknown when none of them is known.
 */
export function runFilaments(
  run: Pick<PrintRun, 'slots' | 'spoolChanges'>,
  roles: RoleSlot[],
): Record<string, Record<string, LotFilament>> {
  const filaments: Record<string, Record<string, LotFilament>> = {};
  for (const { partId, roleId, slot } of roles) {
    const known = [
      run.slots.find((candidate) => candidate.slot === slot)?.filamentId,
      ...run.spoolChanges
        .filter((change) => change.slot === slot)
        .map((change) => change.filamentId),
    ].filter((id) => id !== null && id !== undefined);
    const part = filaments[partId] ?? {};
    part[roleId] =
      known.length === 0
        ? { kind: 'unknown' }
        : { kind: 'filaments', filamentIds: [...new Set(known)] };
    filaments[partId] = part;
  }
  return filaments;
}

/**
 * The filament set of one part as a stable string: its roles sorted by id, each as `roleId=` and the
 * role's filament ids sorted and joined by `+` (`named:` and the colour's id for a colour entered by
 * hand, `unknown` for none), the roles joined by `;`. Two lots of one part with the same filaments
 * give the same key, whatever order the roles or ids came in; a part with no roles gives `none`.
 */
export function filamentKey(filaments: Record<string, LotFilament> | undefined): string {
  const roles = Object.entries(filaments ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (roles.length === 0) return 'none';
  return roles
    .map(([roleId, filament]) => {
      if (filament.kind === 'named') return `${roleId}=named:${filament.namedColourId}`;
      if (filament.kind === 'unknown') return `${roleId}=unknown`;
      return `${roleId}=${[...new Set(filament.filamentIds)].sort().join('+')}`;
    })
    .join(';');
}
