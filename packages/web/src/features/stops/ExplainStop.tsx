import { Help } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { recogniseStop } from '@plastic-barrel/core';
import { lazy, useEffect, useState } from 'react';
import type { PrinterView } from '../../app/api.ts';
import { Button } from '../../ui/Button.tsx';
import { LazyDialog } from '../../ui/LazyDialog.tsx';

const StopExplanationDialog = lazy(() =>
  import('./StopExplanationDialog.tsx').then((module) => ({
    default: module.StopExplanationDialog,
  })),
);

/** What is explained: a Klipper stop in a printer's log, or a print that failed. */
export type StopSubject =
  | { type: 'log'; printerId: string; entryId: string }
  | { type: 'run'; id: string };

/**
 * "Explain": opens why a printer stopped, in plain words. Nothing is asked before the press. Show it
 * only for a stop the farm can explain: a run's `stopCause`, or `explainableStop` for a printer.
 */
export function ExplainStop({
  subject,
  printerName,
  size = 'md',
  onAsking,
  className,
}: {
  subject: StopSubject;
  printerName: string;
  size?: 'md' | 'lg';
  /** Called when the explanation opens and closes. */
  onAsking?: ((asking: boolean) => void) | undefined;
  className?: string;
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    onAsking?.(true);
    return () => onAsking?.(false);
  }, [open, onAsking]);
  const title = subject.type === 'run' ? t`Why this print failed` : t`Why ${printerName} stopped`;
  return (
    <>
      <Button
        size={size}
        {...(className === undefined ? {} : { className })}
        aria-label={
          subject.type === 'run'
            ? t`Explain why the print on ${printerName} failed`
            : t`Explain why ${printerName} stopped`
        }
        onPress={() => setOpen(true)}
      >
        <Help size={size === 'lg' ? 20 : 16} aria-hidden="true" />
        <Trans>Explain</Trans>
      </Button>
      <LazyDialog isOpen={open} title={title} onClose={() => setOpen(false)}>
        <StopExplanationDialog
          subject={subject}
          title={title}
          isOpen={open}
          onClose={() => setOpen(false)}
        />
      </LazyDialog>
    </>
  );
}

/** The stop a printer stands in, when the farm can explain it. */
export function explainableStop(printer: PrinterView): StopSubject | null {
  const stop = printer.warnings.find(
    ({ condition, message }) =>
      (condition === 'klipper_shutdown' || condition === 'klipper_error') &&
      recogniseStop(message) !== null,
  );
  return stop === undefined ? null : { type: 'log', printerId: printer.id, entryId: stop.id };
}
