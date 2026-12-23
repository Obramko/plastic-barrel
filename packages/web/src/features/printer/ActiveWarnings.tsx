import { useLingui } from '@lingui/react/macro';
import type { PrinterView } from '../../app/api.ts';
import { useBytes } from '../../app/units.ts';
import { Alert } from '../../ui/Alert.tsx';
import { useMillimetres } from './BedChart.tsx';
import { type LogItem, useWarningText } from './warningText.ts';

/**
 * The line under a warning. For a bed out of level it is built from the numbers, in the reader's
 * language and number format, not taken from the server's English text: a warning that is still
 * open is judged by the printer's current limit for its kind, so the deviation comes with that
 * limit; one that has cleared shows the deviation alone, as the limit may have changed since. Any
 * other warning, or one without numbers, shows the server's words. An archived printer has no live
 * view, so its entries are judged as cleared ones are.
 */
export function useWarningDetail(): (
  warning: LogItem,
  printer: PrinterView | null,
  open: boolean,
) => string | null {
  const { t } = useLingui();
  const mm = useMillimetres();
  const bytes = useBytes();
  return (warning, printer, open) => {
    const { subject, value } = warning;
    // The message is the kind of restart or the weight before, which the line above already tells.
    if (
      warning.condition === 'spool_corrected' ||
      warning.condition === 'restart_armed' ||
      warning.condition === 'restart_disarmed' ||
      warning.condition === 'restart_after_print'
    ) {
      return null;
    }
    // The message says whose file it was, which the line above already tells.
    if (warning.condition === 'file_deleted') {
      if (value === null) return null;
      const free = bytes(value);
      return t`${free} was free`;
    }
    if (
      warning.condition !== 'bed_out_of_level' ||
      value === null ||
      (subject !== 'controlled' && subject !== 'quick')
    ) {
      return warning.message;
    }
    const deviation = mm.deviation(value);
    if (!open || printer === null) return deviation;
    const limit = mm.limit(
      subject === 'controlled' ? printer.bedLevel.limitMm : printer.bedLevel.quickLimitMm,
    );
    return t`${deviation} over the ${limit} limit`;
  };
}

/**
 * What the printer reports about its own hardware right now, near the top of the page. Nothing when
 * all is well.
 */
export function ActiveWarnings({ printer }: { printer: PrinterView }) {
  const say = useWarningText();
  const detail = useWarningDetail();
  if (printer.warnings.length === 0) return null;
  const critical = printer.warnings.some((warning) => warning.severity === 'critical');
  return (
    <Alert tone={critical ? 'error' : 'warning'}>
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {printer.warnings.map((warning) => {
          const line = detail(warning, printer, true);
          return (
            <li key={warning.id}>
              {say(warning)}
              {line !== null && <span className="block break-words text-muted">{line}</span>}
            </li>
          );
        })}
      </ul>
    </Alert>
  );
}
