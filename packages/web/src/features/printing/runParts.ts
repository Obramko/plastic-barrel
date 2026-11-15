import { useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { partsQuery } from '../production/queries.ts';
import type { PrintRun } from './queries.ts';

/** The name of each part a run made: its allocation names them, the parts list covers the rest. */
export function usePartNames(run: Pick<PrintRun, 'allocation'>): (partId: string) => string {
  const { t } = useLingui();
  const api = useApi();
  const parts = useQuery(partsQuery(api)).data ?? [];
  const names = new Map(parts.map((part) => [part.id, part.name]));
  for (const line of run.allocation) names.set(line.partId, line.partName);
  return (partId) => names.get(partId) ?? t`A part`;
}

/**
 * The parts a run lands, with how many of each: the sum of its allocation lines, or its yields for a
 * print started from the printer, which land as free stock; none for a run with no plate version.
 * The server checks rejects against exactly this (`reject_above_yield`).
 */
export function landedParts(
  run: Pick<PrintRun, 'versionId' | 'source' | 'yields' | 'allocation'>,
): [string, number][] {
  if (run.versionId === null) return [];
  const counts = new Map<string, number>();
  if (run.source === 'printer') {
    for (const [partId, count] of Object.entries(run.yields)) counts.set(partId, count);
  } else {
    for (const line of run.allocation) {
      counts.set(line.partId, (counts.get(line.partId) ?? 0) + line.count);
    }
  }
  return [...counts].filter(([, count]) => count > 0);
}

/** What the printer skipped of a part during the run: rejected already, so a count cannot go below it. */
export function skippedOf(
  run: Pick<PrintRun, 'excludedParts'>,
  partId: string,
  count: number,
): number {
  return Math.min(run.excludedParts[partId] ?? 0, count);
}
