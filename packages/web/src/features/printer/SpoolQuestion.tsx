import { Checkmark, Close } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { lazy, useState } from 'react';
import { errorMessage, type PrinterView, useApi } from '../../app/api.ts';
import { mergePrinter } from '../../app/events.ts';
import { PRINTERS_KEY } from '../../app/printers.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { LazyDialog } from '../../ui/LazyDialog.tsx';
import { printerOnTool } from './untracked.ts';

/** The spool picker loads when "Yes" first opens it: the question comes up only after a runout. */
const SpoolPicker = lazy(() =>
  import('../spools/SpoolPicker.tsx').then((module) => ({ default: module.SpoolPicker })),
);
const UnlinkDialog = lazy(() =>
  import('./UnlinkDialog.tsx').then((module) => ({ default: module.UnlinkDialog })),
);

export interface SpoolQuestionButtonsProps {
  printer: PrinterView;
  /** Puts the printer's name in the buttons' accessible names, for a list of printers. */
  named?: boolean;
  className?: string;
  /**
   * Shows only "Yes" to "Same filament loaded?", where the panel already offers "Choose a spool"
   * and "Change the list".
   */
  yesOnly?: boolean;
}

/**
 * "Yes" and "No" to "Spool replaced?" (main design 4.5.16). "Yes" is "Spool replaced": for a Spoolman
 * spool it opens the spool picker, and a filament entered by hand counts as full. "No" says the spool
 * that ran out is still on. Either answer takes the question away.
 */
export function SpoolQuestionButtons({
  printer: whole,
  named = false,
  className,
  yesOnly = false,
}: SpoolQuestionButtonsProps) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  // On a printer that keeps a spool per tool the question is about one of them.
  const tool = whole.spoolQuestion?.tool ?? null;
  const printer = printerOnTool(whole, tool);
  // A filament entered by hand only needs to hear that a full spool is on; a Spoolman spool is picked.
  const manual = printer.spool?.source === 'manual';
  const [picking, setPicking] = useState(false);
  const [listing, setListing] = useState(false);
  // "Same filament loaded?" about a printer without tracking (untracked filament design 8.5).
  const untracked = printer.spoolQuestion?.untracked === true;
  const [pending, setPending] = useState<'yes' | 'no' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const filamentId = printer.spool?.filamentId;

  async function answer(kept: boolean) {
    setProblem(null);
    setPending(kept ? 'no' : 'yes');
    const params = { path: { id: printer.id } };
    const sent = await (kept
      ? api.POST('/api/printers/{id}/spool-kept', { params })
      : api.POST('/api/printers/{id}/spool-replaced', {
          params,
          body: tool === null ? {} : { tool },
        })
    ).catch(() => null);
    setPending(null);
    const view = sent?.data;
    if (view !== undefined) {
      queryClient.setQueryData<PrinterView[]>(PRINTERS_KEY, (list) => mergePrinter(list, view));
      return;
    }
    setProblem(
      (sent === null ? null : errorMessage(sent.error)) ??
        t`Could not reach the server. Try again in a moment.`,
    );
  }

  function yes() {
    if (manual) void answer(false);
    else {
      setProblem(null);
      setPicking(true);
    }
  }

  if (untracked) {
    return (
      <div className={`flex min-w-0 flex-col gap-2 ${className ?? ''}`}>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="brass"
            isPending={pending === 'no'}
            onPress={() => void answer(true)}
            {...(named ? { 'aria-label': t`Yes, the same filament is on ${printer.name}` } : {})}
          >
            <Checkmark size={16} aria-hidden="true" />
            <Trans>Yes</Trans>
          </Button>
          {!yesOnly && (
            <>
              <Button
                onPress={() => setListing(true)}
                {...(named ? { 'aria-label': t`Change the list of ${printer.name}` } : {})}
              >
                <Trans>Change the list</Trans>
              </Button>
              <Button
                onPress={() => setPicking(true)}
                {...(named ? { 'aria-label': t`Choose a spool for ${printer.name}` } : {})}
              >
                <Trans>Choose a spool</Trans>
              </Button>
            </>
          )}
        </div>
        {problem !== null && <Alert tone="error">{problem}</Alert>}
        <LazyDialog
          isOpen={listing}
          title={t`What is on ${printer.name}`}
          onClose={() => setListing(false)}
        >
          <UnlinkDialog
            printer={printer}
            tool={tool}
            isOpen={listing}
            onClose={() => setListing(false)}
            card="untracked"
          />
        </LazyDialog>
        <LazyDialog
          isOpen={picking}
          title={t`Choose a spool for ${printer.name}`}
          onClose={() => setPicking(false)}
        >
          <SpoolPicker
            isOpen={picking}
            onClose={() => setPicking(false)}
            printer={{ id: printer.id, name: printer.name }}
            {...(tool === null ? {} : { tool, spoolId: null })}
            profileId={null}
            mode="change"
            onDone={() => setPicking(false)}
          />
        </LazyDialog>
      </div>
    );
  }

  return (
    <div className={`flex min-w-0 flex-col gap-2 ${className ?? ''}`}>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="brass"
          isPending={pending === 'yes'}
          onPress={yes}
          {...(named ? { 'aria-label': t`Yes, the spool on ${printer.name} was replaced` } : {})}
        >
          <Checkmark size={16} aria-hidden="true" />
          <Trans>Yes</Trans>
        </Button>
        <Button
          isPending={pending === 'no'}
          onPress={() => void answer(true)}
          {...(named ? { 'aria-label': t`No, the same spool is on ${printer.name}` } : {})}
        >
          <Close size={16} aria-hidden="true" />
          <Trans>No</Trans>
        </Button>
      </div>
      {problem !== null && <Alert tone="error">{problem}</Alert>}
      <LazyDialog
        isOpen={picking}
        title={t`Spool replaced on ${printer.name}`}
        onClose={() => setPicking(false)}
      >
        <SpoolPicker
          isOpen={picking}
          onClose={() => setPicking(false)}
          printer={{ id: printer.id, name: printer.name }}
          {...(tool === null ? {} : { tool })}
          profileId={null}
          mode="replaced"
          {...(filamentId != null ? { loadedFilamentId: filamentId } : {})}
          onDone={() => setPicking(false)}
        />
      </LazyDialog>
    </div>
  );
}
