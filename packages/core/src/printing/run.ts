import type { ManualFilament } from '../farm.ts';
import type { ConnectionState, JobSnapshot } from '../printer.ts';
import type { LotFilament } from '../production/colour-rules.ts';
import type { AllocationLine } from '../production/order-book.ts';
import type { RoleSlot } from '../production/plates.ts';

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
}

/** One print on one printer (spec 4.1). A one-off print has a path, no version and no allocation. */
export interface PrintRun {
  id: string;
  printerId: string | null;
  printerName: string;
  versionId: string | null;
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
  overrides: RunOverrides;
  reachedAt: Partial<Record<RunState, Date>>;
  settledAt: Date | null;
  createdAt: Date;
}

/** Where a run moves next. */
export interface RunStep {
  state: RunState;
  outcome?: RunOutcome;
  reason?: string;
}

/**
 * What a printer's job says about its open run; null when it says nothing new. A printer that is away
 * says nothing. A finished job ends a run only once the run printed: `print_stats` keeps the last job,
 * which may be the same file printed before.
 */
export function followJob(
  run: PrintRun,
  job: JobSnapshot,
  connection: ConnectionState,
): RunStep | null {
  if (connection !== 'online') return null;
  const ours = job.filename === run.path;
  if (run.state === 'starting' || run.state === 'unclear') {
    return job.state === 'printing' && ours ? { state: 'printing' } : null;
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

/** Whether a run's lines count as parts on their way (spec 4.3). */
export function runCountsAsRunning(
  run: Pick<PrintRun, 'state' | 'outcome' | 'settledAt'>,
): boolean {
  if (run.state !== 'ended') return true;
  return run.outcome === 'complete' && run.settledAt === null;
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
