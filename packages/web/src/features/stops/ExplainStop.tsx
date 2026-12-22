import { Help } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { recogniseStop } from '@plastic-barrel/core';
import { lazy, useEffect, useState } from 'react';
import type { PrinterView } from '../../app/api.ts';
import { useMayAskAbout } from '../../app/questions.ts';
import { Button } from '../../ui/Button.tsx';
import { LazyDialog } from '../../ui/LazyDialog.tsx';

const StopExplanationDialog = lazy(() =>
  import('./StopExplanationDialog.tsx').then((module) => ({
    default: module.StopExplanationDialog,
  })),
);

/**
 * What is explained: a Klipper stop in a printer's log, a print that failed, or a stop the farm has
 * no text for, which the AI is asked about.
 */
export type StopSubject =
  | { type: 'log'; printerId: string; entryId: string }
  | { type: 'run'; id: string }
  | { type: 'unknown'; printerId: string; entryId: string; message: string | null };

/**
 * "Explain": opens why a printer stopped, in plain words. Nothing is asked before the press. Show it
 * only for a stop someone can explain: a run's `stopCause`, or `useExplainableStop` for a printer.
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

const STOPS: ReadonlySet<string> = new Set(['klipper_shutdown', 'klipper_error']);

/** The warning about the stop a printer stands in, one the farm can explain first. */
export function stopWarning(printer: PrinterView): PrinterView['warnings'][number] | undefined {
  const stops = printer.warnings.filter(({ condition }) => STOPS.has(condition));
  return stops.find(({ message }) => recogniseStop(message) !== null) ?? stops[0];
}

/** The stop a printer stands in, when the farm can explain it or the person may ask the AI. */
export function useExplainableStop(printer: PrinterView): StopSubject | null {
  const mayAsk = useMayAskAbout();
  const stop = stopWarning(printer);
  if (stop === undefined) return null;
  const { id: entryId, message } = stop;
  if (recogniseStop(message) !== null) return { type: 'log', printerId: printer.id, entryId };
  return mayAsk ? { type: 'unknown', printerId: printer.id, entryId, message } : null;
}
