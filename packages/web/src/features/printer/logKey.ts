import { PRINTERS_KEY } from '../../app/printers.ts';

/** The query key of a printer's log; whatever changes the log refreshes it by this key. */
export function logKey(id: string) {
  return [...PRINTERS_KEY, id, 'log'] as const;
}
