import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage, type PrinterView, useApi } from '../../app/api.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { Section } from '../../ui/Section.tsx';
import { ManualFilamentForm } from '../printer/SpoolCard.tsx';
import { namedColoursQuery } from '../production/queries.ts';
import { SpoolPicker } from '../spools/SpoolPicker.tsx';
import { PRINT_RUNS_KEY, type PrintRun } from './queries.ts';
import { useLoadText } from './runText.ts';

/** The spool picked during this pause for the slot the change leads to; undefined before that. */
function pickedSpool(run: PrintRun, slot: number) {
  const pausedAt = run.reachedAt.paused;
  return run.spoolChanges
    .filter((change) => change.slot === slot && pausedAt !== undefined && change.at >= pausedAt)
    .at(-1);
}

/**
 * What the printer page says at a filament change at a pause (M2b spec 6.1): what to load and the
 * spool for the next slot, and Resume, which asks first: without filament the print goes on empty.
 */
export function PauseChangeCard({
  printer,
  run,
  change,
}: {
  printer: PrinterView;
  run: PrintRun;
  change: NonNullable<PrintRun['pauseChange']>;
}) {
  const { t } = useLingui();
  const api = useApi();
  const client = useQueryClient();
  const me = useMe().data;
  const loadText = useLoadText();
  const named = useQuery(namedColoursQuery(api)).data ?? [];
  const [picking, setPicking] = useState(false);
  const [entering, setEntering] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const canPick = me != null && can(me, 'prints.start');
  const picked = pickedSpool(run, change.toSlot);
  const number = change.index + 1;
  const total = change.total;
  const grams = change.grams === null ? null : Math.round(change.grams);
  const spoolId = picked?.spoolId ?? null;
  const manual = picked?.manual ?? null;
  const name = printer.name;

  async function notAChange(): Promise<void> {
    setRefused(null);
    const { response, error } = await api.POST('/api/print-runs/{id}/not-a-change', {
      params: { path: { id: run.id } },
    });
    if (!response.ok) setRefused(errorMessage(error) ?? t`The answer was not taken. Try again.`);
    else void client.invalidateQueries({ queryKey: PRINT_RUNS_KEY });
  }

  async function resume(): Promise<string | null> {
    const { response, error } = await api.POST('/api/printers/{id}/resume', {
      params: { path: { id: printer.id } },
    });
    return response.ok ? null : (errorMessage(error) ?? t`The print did not resume.`);
  }

  return (
    <Section title={loadText(change)}>
      <div aria-live="polite" className="flex flex-col gap-3">
        <p className="m-0 text-meta text-muted">
          {grams === null ? (
            <Trans>
              Change {number} of {total}
            </Trans>
          ) : (
            <Trans>
              Change {number} of {total}, needs {grams} g
            </Trans>
          )}
        </p>
        {picked !== undefined && (
          <p role="status" className="m-0 text-done">
            {spoolId !== null ? (
              <Trans>Spool №{spoolId} is recorded for this colour.</Trans>
            ) : (
              <Trans>
                {manual?.material} {manual?.colour} is recorded for this colour.
              </Trans>
            )}
          </p>
        )}
        {canPick && (
          <div className="flex flex-wrap gap-2">
            <Button
              variant={picked === undefined ? 'brass' : 'plain'}
              onPress={() => setPicking(true)}
            >
              {picked === undefined ? t`Pick the spool` : t`Pick another spool`}
            </Button>
            <Button variant="quiet" onPress={() => setEntering(true)}>
              <Trans>Enter by hand</Trans>
            </Button>
            <Button variant="plain" onPress={() => setResuming(true)}>
              <Trans>Resume the print</Trans>
            </Button>
          </div>
        )}
        {canPick && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-rule border-t pt-3">
            <span className="text-meta text-muted">
              <Trans>Paused it yourself, to look at the print?</Trans>
            </span>
            <Button variant="plain" onPress={() => void notAChange()}>
              <Trans>This is not a change</Trans>
            </Button>
          </div>
        )}
        {refused !== null && <Alert tone="error">{refused}</Alert>}
      </div>
      {canPick && (
        <>
          <ConfirmDialog
            title={t`Resume the print on ${name}?`}
            isOpen={resuming}
            onClose={() => setResuming(false)}
            confirmLabel={t`Resume`}
            tone="brass"
            onConfirm={resume}
          >
            <Trans>The filament must be in the nozzle: the print goes on at once.</Trans>
          </ConfirmDialog>
          <SpoolPicker
            isOpen={picking}
            onClose={() => setPicking(false)}
            printer={{ id: printer.id, name: printer.name }}
            profileId={change.profile?.id ?? null}
            mode="change"
            runId={run.id}
            pausedRunId={run.id}
            onDone={() => {}}
          />
          <Modal
            title={t`Filament on ${printer.name}`}
            isOpen={entering}
            onOpenChange={setEntering}
          >
            <ManualFilamentForm
              printer={printer}
              named={named}
              runId={run.id}
              onDone={() => setEntering(false)}
            />
          </Modal>
        </>
      )}
    </Section>
  );
}
