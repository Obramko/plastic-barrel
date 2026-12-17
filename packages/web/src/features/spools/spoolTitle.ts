import type { PrinterView } from '../../app/api.ts';
import { useSpoolLabel } from './spoolLabel.ts';

type Spool = NonNullable<PrinterView['spool']>;

/** A loaded spool in words: the first line of its label, as the farm's settings say (spool label design). */
export function useSpoolTitle(): (spool: Spool) => string {
  const look = useSpoolLabel();
  return (spool) => look(spool).parts.title;
}
