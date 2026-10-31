import { useLingui } from '@lingui/react/macro';
import { useDates } from '../../app/dates.ts';
import { formatCell } from '../farm/position.ts';
import type { ArchivedPrinter } from './queries.ts';

/** The words the archive uses for where a printer stood and when it left. */
export function useArchiveText() {
  const { t } = useLingui();
  const dates = useDates();
  return {
    /** "Was in Cat tower · B3, Warehouse", or that it had no place; the cell as the farm names it. */
    wasIn(archivedFrom: ArchivedPrinter['archivedFrom']): string {
      if (archivedFrom === null) return t`Had no place`;
      const place = `${archivedFrom.placeName} · ${formatCell(archivedFrom)}`;
      const location = archivedFrom.locationName;
      return t`Was in ${place}, ${location}`;
    },
    /** The day a printer was archived, with its year: an archive reaches back a long way. */
    day(iso: string): string {
      return dates.format(new Date(iso), { day: 'numeric', month: 'short', year: 'numeric' });
    },
  };
}
