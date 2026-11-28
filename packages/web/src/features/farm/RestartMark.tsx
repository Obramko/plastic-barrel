import { Restart } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import type { PrinterView } from '../../app/api.ts';

/**
 * A line in `text-meta` saying the printer restarts once its print ends (F208), for every way the
 * farm page shows a printer; none while no restart waits. Where the line is cut, its title holds
 * the words.
 */
export function RestartMark({ printer }: { printer: PrinterView }) {
  const { t } = useLingui();
  if (printer.restartAfterPrint == null) return null;
  const words = t`Restart after the print`;
  return (
    <span title={words} className="inline-flex min-w-0 items-center gap-1 text-meta text-muted">
      <Restart size={14} aria-hidden="true" className="shrink-0" />
      <span className="truncate">{words}</span>
    </span>
  );
}
