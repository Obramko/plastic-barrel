import { Checkmark } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';

import { changeRunRejects, PRINT_RUNS_KEY, type PrintRun, Refused, runAllGood } from './queries.ts';
import { RejectSteppers } from './RejectsDialog.tsx';
import { RejectReasonPicker } from './rejectReasons.tsx';
import { landedParts, skippedOf, usePartNames } from './runParts.ts';

/**
 * What a settled run delivered, as numbers of rejects per part: the ones it has now, and never
 * below what the printer skipped nor above what the run made.
 */
export function currentRejects(run: PrintRun): Record<string, number> {
  return Object.fromEntries(
    landedParts(run).map(([partId, count]) => [
      partId,
      Math.min(Math.max(run.rejects[partId] ?? 0, skippedOf(run, partId, count)), count),
    ]),
  );
}

/** Whether a run can have its rejects changed: its plate is cleared and it made parts. */
export function canChangeRejects(
  run: Pick<
    PrintRun,
    'state' | 'outcome' | 'settledAt' | 'versionId' | 'source' | 'yields' | 'allocation'
  >,
): boolean {
  return (
    run.state === 'ended' &&
    run.outcome === 'complete' &&
    run.settledAt !== null &&
    landedParts(run).length > 0
  );
}

/**
 * "Rejects on Mittens", for a run whose plate was cleared long ago: the same steppers as the clear,
 * opening with the rejects the run has. A run that waits for details loses its mark on saving;
 * "All good" says the numbers are right as they are. Needs `prints.reject`; the caller checks.
 */
export function ChangeRejectsDialog({ run, onClose }: { run: PrintRun; onClose: () => void }) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const partName = usePartNames(run);
  const made = landedParts(run);
  const start = currentRejects(run);
  const [counts, setCounts] = useState(start);
  const [reasonId, setReasonId] = useState(run.rejectReasonId);
  const [pending, setPending] = useState<'save' | 'good' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const marked = run.details !== null;
  const changed = made.filter(([partId]) => (counts[partId] ?? 0) !== (start[partId] ?? 0));
  const total = made.reduce((sum, [partId]) => sum + (counts[partId] ?? 0), 0);
  // A print with no rejects has no reason, so a tap on one alone changes nothing to save.
  const newReason = total > 0 && reasonId !== run.rejectReasonId;
  const printerName = run.printerName;
  const plateName = run.plate?.name;
  const versionNumber = run.plate?.versionNumber;

  async function submit(how: 'save' | 'good') {
    setPending(how);
    setProblem(null);
    try {
      if (how === 'good') {
        await runAllGood(api, run.id);
      } else {
        // Parts the dialog does not show keep the numbers the run has.
        const rejects = Object.fromEntries(
          Object.entries({ ...run.rejects, ...counts }).filter(([, count]) => count > 0),
        );
        await changeRunRejects(api, run.id, rejects, reasonId);
      }
    } catch (error) {
      setPending(null);
      setProblem(
        error instanceof Refused
          ? (errorMessage({ code: error.code, message: error.message }) ??
              t`The server did not take the numbers.`)
          : t`Could not reach the server. Try again in a moment.`,
      );
      return;
    }
    void queryClient.invalidateQueries({ queryKey: PRINT_RUNS_KEY });
    onClose();
  }

  return (
    <Modal title={t`Rejects on ${printerName}`} isOpen onOpenChange={(open) => !open && onClose()}>
      {plateName !== undefined && (
        <p className="m-0 font-medium">{t`${plateName}, version ${versionNumber}`}</p>
      )}
      <RejectSteppers run={run} counts={counts} onChange={setCounts} />
      <RejectReasonPicker value={reasonId} kept={run.rejectReasonId} onChange={setReasonId} />
      <div className="flex flex-col gap-1 border-rule border-t pt-3 text-muted" aria-live="polite">
        {run.details === 'needs_details' ? (
          <p className="m-0">
            <Trans>The print waits for these numbers. Saving keeps them on the print.</Trans>
          </p>
        ) : (
          changed.map(([partId]) => {
            const name = partName(partId);
            const was = start[partId] ?? 0;
            const now = counts[partId] ?? 0;
            const by = Math.abs(now - was);
            return (
              <p key={partId} className="m-0">
                {now < was
                  ? t({
                      message: plural(by, {
                        one: `${name}: ${now} rejected instead of ${was}, so # more counts as good.`,
                        other: `${name}: ${now} rejected instead of ${was}, so # more count as good.`,
                      }),
                    })
                  : t({
                      message: plural(by, {
                        one: `${name}: ${now} rejected instead of ${was}, so # less counts as good.`,
                        other: `${name}: ${now} rejected instead of ${was}, so # less count as good.`,
                      }),
                    })}
              </p>
            );
          })
        )}
        {run.details !== 'needs_details' && changed.length === 0 && (
          <p className="m-0">
            <Trans>Change a number to correct what this print delivered.</Trans>
          </p>
        )}
      </div>
      {problem !== null && <Alert tone="error">{problem}</Alert>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {marked ? (
          <Button
            variant="plain"
            isPending={pending === 'good'}
            isDisabled={pending === 'save'}
            onPress={() => void submit('good')}
          >
            <Trans>All good</Trans>
          </Button>
        ) : (
          <span />
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="quiet" onPress={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button
            variant="brass"
            isPending={pending === 'save'}
            isDisabled={pending === 'good' || (!marked && changed.length === 0 && !newReason)}
            onPress={() => void submit('save')}
          >
            {pending !== 'save' && <Checkmark size={16} aria-hidden="true" />}
            <Trans>Save</Trans>
          </Button>
        </div>
      </div>
    </Modal>
  );
}
