import { Trans, useLingui } from '@lingui/react/macro';
import { Alert } from '../../ui/Alert.tsx';
import { ChoiceCards } from '../../ui/ChoiceCards.tsx';
import { useBatchName } from './AllocationLines.tsx';
import type { AllocationLine, StartPreview } from './queries.ts';

export interface SpoolWarningsProps {
  printerName: string;
  preview: StartPreview;
  lines: AllocationLine[];
  canMap: boolean;
  saveLink: boolean;
  onSaveLink: (save: boolean) => void;
}

/** What to say about the loaded spool (spec 5.5); none of it refuses the start. */
export function SpoolWarnings(props: SpoolWarningsProps) {
  const { printerName, preview, lines, canMap, saveLink, onSaveLink } = props;
  const { t } = useLingui();
  const batchName = useBatchName();
  const spool = preview.spool;
  const spoolName = spool === null ? '' : spool.material;
  const refused = lines.flatMap((line) => {
    const batch = preview.batches.find(
      (candidate) => candidate.batchId === line.batchId && candidate.partId === line.partId,
    );
    return batch === undefined || batch.accepted ? [] : [{ line, batch }];
  });
  return (
    <>
      {preview.warnings.map((warning) => {
        if (warning.kind === 'not_linked') {
          const profile = preview.names.profiles[warning.profileId ?? ''] ?? '';
          return (
            <div key={warning.kind} className="flex flex-col gap-2">
              <Alert tone="warning">
                <Trans>
                  {spoolName} is not linked to {profile}, the file’s profile.
                </Trans>
              </Alert>
              {canMap && (
                <ChoiceCards
                  label={t`What to do with the link`}
                  labelHidden
                  columns={2}
                  value={saveLink ? 'save' : 'once'}
                  onChange={(value) => onSaveLink(value === 'save')}
                  options={[
                    { id: 'once', label: t`This time only` },
                    { id: 'save', label: t`Save the link` },
                  ]}
                />
              )}
            </div>
          );
        }
        if (warning.kind === 'may_run_short') {
          const left = Math.round(warning.remainingG ?? 0);
          const needed = Math.round(warning.neededG ?? 0);
          return (
            <Alert key={warning.kind} tone="warning">
              <Trans>
                About {left} g left, the plate needs {needed} g: a spool change during the print.
              </Trans>{' '}
              <Trans>
                Spoolman tends to count high; the filament sensor pauses {printerName} if it runs
                out.
              </Trans>
            </Alert>
          );
        }
        return null;
      })}
      {refused.map(({ line, batch }) => {
        const name = preview.names.parts[line.partId] ?? '';
        const label = batchName(batch);
        return (
          <Alert key={`${line.partId}-${batch.batchId}`} tone="warning">
            <Trans>
              {name} will not count for {label}: the parts land in stock, not in it. Pick another
              batch above, or no order.
            </Trans>
          </Alert>
        );
      })}
    </>
  );
}
