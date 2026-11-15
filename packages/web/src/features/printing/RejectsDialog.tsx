import { Checkmark, MisuseOutline } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { useBatchName } from './AllocationLines.tsx';
import type { PrintRun } from './queries.ts';
import { landedParts, skippedOf, usePartNames } from './runParts.ts';

/** What the dialog hands back: the numbers a person counted, or the wish to count later. */
export type RejectsAnswer = { rejects: Record<string, number> } | 'some_rejected';

/**
 * A stepper for each part a run landed, from what the printer skipped up to what the run made, with
 * where its parts went. The clear's dialog and the change of a settled run's rejects share it.
 */
export function RejectSteppers({
  run,
  counts,
  onChange,
}: {
  run: PrintRun;
  counts: Record<string, number>;
  onChange: (next: Record<string, number>) => void;
}) {
  const { t } = useLingui();
  const partName = usePartNames(run);
  const batchName = useBatchName();
  return (
    <ul className="m-0 flex list-none flex-col p-0">
      {landedParts(run).map(([partId, count]) => {
        const name = partName(partId);
        const skipped = skippedOf(run, partId, count);
        const printed = run.yields[partId] ?? count;
        const where = run.allocation
          .filter((line) => line.partId === partId)
          .map((line) =>
            line.orderName === null || line.batchNumber === null
              ? t`free stock`
              : batchName({ batchNumber: line.batchNumber, orderName: line.orderName }),
          )
          .join(', ');
        return (
          <li
            key={partId}
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-rule border-t py-3"
          >
            <div className="flex min-w-0 flex-1 basis-36 flex-col gap-0.5">
              <span className="[overflow-wrap:anywhere] font-medium">{name}</span>
              <span className="text-meta text-muted">
                {where === '' ? t`printed ${printed}` : t`printed ${printed}, for ${where}`}
              </span>
              {skipped > 0 && (
                <StatusMark
                  icon={MisuseOutline}
                  tone="text-err"
                  truncate={false}
                  label={t`The printer skipped ${skipped} during the print: the count cannot go below that.`}
                />
              )}
            </div>
            <div className="flex items-center gap-2">
              <span className="text-meta text-muted">
                <Trans>Rejected</Trans>
              </span>
              <NumberField
                label={t`Rejected ${name}`}
                labelHidden
                incrementLabel={t`One more rejected ${name}`}
                decrementLabel={t`One fewer rejected ${name}`}
                minValue={skipped}
                maxValue={count}
                value={counts[partId] ?? 0}
                onChange={(next) => onChange({ ...counts, [partId]: next })}
              />
              <span className="text-meta text-muted">{t`of ${count}`}</span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export interface RejectsDialogProps {
  printerName: string;
  /** The run whose plate is cleared; its numbers are as they were when the dialog opened. */
  run: PrintRun;
  onClose: () => void;
  /** Clears the plate this way; resolves to a message when the server refused, or null. */
  onSubmit: (answer: RejectsAnswer) => Promise<string | null>;
}

/**
 * "Rejects on Mittens": a stepper for each part the print made, from 0 to what it made, opening with
 * the objects the printer skipped already counted. "Enter later" clears the plate now and leaves the
 * numbers for the page that collects them (M2c spec 4).
 */
export function RejectsDialog({ printerName, run, onClose, onSubmit }: RejectsDialogProps) {
  const { t } = useLingui();
  const made = landedParts(run);
  const [counts, setCounts] = useState<Record<string, number>>(() =>
    Object.fromEntries(made.map(([partId, count]) => [partId, skippedOf(run, partId, count)])),
  );
  const [pending, setPending] = useState<'confirm' | 'later' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const total = made.reduce((sum, [, count]) => sum + count, 0);
  const rejected = made.reduce((sum, [partId]) => sum + (counts[partId] ?? 0), 0);
  const good = total - rejected;
  const plateName = run.plate?.name;
  const versionNumber = run.plate?.versionNumber;

  async function submit(answer: RejectsAnswer, how: 'confirm' | 'later') {
    setPending(how);
    setProblem(null);
    let refused: string | null;
    try {
      refused = await onSubmit(answer);
    } catch {
      refused = t`Could not reach the server. Try again in a moment.`;
    }
    setPending(null);
    if (refused === null) onClose();
    else setProblem(refused);
  }

  return (
    <Modal title={t`Rejects on ${printerName}`} isOpen onOpenChange={(open) => !open && onClose()}>
      {plateName !== undefined && (
        <p className="m-0 font-medium">{t`${plateName}, version ${versionNumber}`}</p>
      )}
      <p className="m-0 text-muted">
        <Trans>How many parts of each kind are rejected? The rest go on.</Trans>
      </p>
      <RejectSteppers run={run} counts={counts} onChange={setCounts} />
      <p className="m-0 border-rule border-t pt-3 text-muted" aria-live="polite">
        {rejected === 0
          ? t({
              message: plural(total, {
                one: 'The part is good.',
                other: 'All # parts are good.',
              }),
            })
          : t`${good} of ${total} are good, ${rejected} rejected.`}
      </p>
      {problem !== null && <Alert tone="error">{problem}</Alert>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          variant="plain"
          isPending={pending === 'later'}
          isDisabled={pending === 'confirm'}
          onPress={() => void submit('some_rejected', 'later')}
        >
          <Trans>Enter later</Trans>
        </Button>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="quiet" onPress={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button
            variant="brass"
            isPending={pending === 'confirm'}
            isDisabled={pending === 'later'}
            onPress={() =>
              void submit(
                { rejects: Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0)) },
                'confirm',
              )
            }
          >
            {pending !== 'confirm' && <Checkmark size={16} aria-hidden="true" />}
            {rejected === 0
              ? t`Cleared`
              : t({
                  message: plural(rejected, {
                    one: 'Cleared, # rejected',
                    other: 'Cleared, # rejected',
                  }),
                })}
          </Button>
        </div>
      </div>
      <p className="m-0 max-w-prose text-meta text-muted">
        <Trans>
          “Enter later” clears the plate now. The details wait on the{' '}
          <Link to="/needs-details" onClick={onClose} className="text-brass-hi">
            Needs details
          </Link>{' '}
          page for the numbers.
        </Trans>
      </p>
    </Modal>
  );
}
