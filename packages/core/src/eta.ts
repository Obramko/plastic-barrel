import type { JobSnapshot } from './printer.ts';
import { type FileRepeat, passShare } from './printing/repeat.ts';

/** Below this progress the progress-based extrapolation is too noisy to use. */
const MIN_PROGRESS = 0.05;

/**
 * Seconds left in the current print (spec 4.2.4). Early on it trusts the print's whole time, later
 * the extrapolation from progress: the two are blended with progress itself as the weight. The whole
 * time is `historyS`, the print time of the run's plate version from its finished prints, when there
 * is one, else the slicer's estimate in the file.
 */
export function estimateRemainingS(
  job: JobSnapshot,
  historyS: number | null = null,
): number | null {
  if (job.state !== 'printing' && job.state !== 'paused') {
    return null;
  }
  const elapsed = job.printDurationS ?? 0;
  const totalS = historyS ?? job.estimatedTotalS;
  const whole = totalS === null ? null : Math.max(0, totalS - elapsed);
  const progress = job.progress !== null && job.progress > MIN_PROGRESS ? job.progress : null;
  const extrapolated = progress === null ? null : Math.max(0, elapsed / progress - elapsed);

  if (whole !== null && extrapolated !== null && progress !== null) {
    return Math.round(whole * (1 - progress) + extrapolated * progress);
  }
  const single = whole ?? extrapolated;
  return single === null ? null : Math.round(single);
}

/** What the farm knows of a print that repeats its plate, besides what the printer reports. */
export interface RepeatNote {
  repeat: FileRepeat;
  /** The file, as the printer's job names it; the note says nothing of another one. */
  path: string;
  /**
   * The code of the plate takes the parts off, so the bed is empty once the job ends complete
   * (repeated G-code design 5.3).
   */
  clears: boolean;
  /** The passes finished. */
  made: number;
  /** The passes the print takes in all; null while their number is open. */
  planned: number | null;
  /** The job's print time when the last finished pass ended, in seconds. */
  markS: number;
}

/** The pass under way and the whole print, each with its own progress and time left. */
export interface PassTimes {
  /** The pass under way, from 1. */
  number: number;
  planned: number | null;
  /** The share of the pass that is done. */
  progress: number | null;
  remainingS: number | null;
  /** The share of the whole print that is done; null while the number of passes is open. */
  printProgress: number | null;
  printRemainingS: number | null;
  /** Nobody clears the plate once the print ends complete; see `RepeatNote.clears`. */
  clearsItself: boolean;
}

/**
 * The two progresses and times left of a print that repeats its plate (repeated G-code design 5.6):
 * the pass counts from the end of the last one, by its time from history or the slicer's, which are
 * for one pass, and the print adds a whole pass for each one after it. Null when nothing prints.
 */
export function passTimes(
  job: JobSnapshot,
  note: RepeatNote,
  historyS: number | null = null,
): PassTimes | null {
  if (job.state !== 'printing' && job.state !== 'paused') return null;
  const progress = job.progress === null ? null : passShare(note.repeat, job.progress);
  const elapsed = Math.max(0, (job.printDurationS ?? 0) - note.markS);
  const remainingS = estimateRemainingS({ ...job, progress, printDurationS: elapsed }, historyS);
  const passS =
    historyS ?? job.estimatedTotalS ?? (remainingS === null ? null : elapsed + remainingS);
  const { made, planned } = note;
  const after = planned === null ? null : Math.max(0, planned - made - 1);
  return {
    number: made + 1,
    planned,
    progress,
    remainingS,
    printProgress:
      planned === null || progress === null ? null : Math.min(1, (made + progress) / planned),
    printRemainingS:
      after === null || remainingS === null || passS === null
        ? null
        : Math.round(remainingS + after * passS),
    clearsItself: note.clears,
  };
}
