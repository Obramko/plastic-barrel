import type { PrinterView } from '../../app/api.ts';

export interface ModeMarkProps {
  printer: PrinterView;
  size?: 14 | 16;
  /** Layout only, such as lifting the mark above a row's link. */
  className?: string;
}

/**
 * A small mark at the end of a printer's name line that says who starts its next print (scheduler
 * switch spec 6). No printer has one while the scheduler is off (spec 6.1), and Off is the only mode
 * left until the simple player of stage 5 (rethink spec 11.4), so it shows nothing for now.
 */
export function ModeMark(_props: ModeMarkProps): null {
  return null;
}
