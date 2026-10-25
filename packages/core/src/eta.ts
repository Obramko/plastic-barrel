import type { JobSnapshot } from './printer.ts';

/** Below this progress the progress-based extrapolation is too noisy to use. */
const MIN_PROGRESS = 0.05;

/**
 * Seconds left in the current print (spec 4.2.4). Early on it trusts the slicer estimate, later the
 * extrapolation from progress: the two are blended with progress itself as the weight. `correction`
 * scales the slicer estimate with what this printer's history says about its slicer accuracy.
 */
export function estimateRemainingS(job: JobSnapshot, correction = 1): number | null {
  if (job.state !== 'printing' && job.state !== 'paused') {
    return null;
  }
  const elapsed = job.printDurationS ?? 0;
  const slicer =
    job.estimatedTotalS === null ? null : Math.max(0, job.estimatedTotalS * correction - elapsed);
  const progress = job.progress !== null && job.progress > MIN_PROGRESS ? job.progress : null;
  const extrapolated = progress === null ? null : Math.max(0, elapsed / progress - elapsed);

  if (slicer !== null && extrapolated !== null && progress !== null) {
    return Math.round(slicer * (1 - progress) + extrapolated * progress);
  }
  const single = slicer ?? extrapolated;
  return single === null ? null : Math.round(single);
}
