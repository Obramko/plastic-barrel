import type { JobSnapshot } from './printer.ts';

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
