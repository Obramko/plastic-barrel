import { Play } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { errorMessage, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { printersQuery } from '../../app/printers.ts';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { useQueueName } from '../queues/queueText.ts';
import { SpoolLabel } from '../spools/SpoolLabel.tsx';
import { useConfirmationLines, usePlateName, useStartWhy } from './decisionText.tsx';
import { SCHEDULER_DECISIONS_KEY, type StartDecision } from './queries.ts';

export interface StartConfirmationProps {
  printerId: string;
  printerName: string;
  start: StartDecision;
  onClose: () => void;
}

/**
 * Confirms a start the scheduler holds for a person (`POST /api/printers/{id}/start-confirmation`):
 * the plate, its queue and why it was chosen, the loaded spool and why a person confirms it.
 */
export function StartConfirmation({
  printerId,
  printerName,
  start,
  onClose,
}: StartConfirmationProps) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const now = useNow();
  const plateName = usePlateName();
  const queueName = useQueueName();
  const why = useStartWhy()(start, now);
  const lines = useConfirmationLines()(start);
  const spool = start.loadedSpool;
  // The printer's own spool draws the label; the decision's words stand in until the list loads.
  const loaded = useQuery(printersQuery(api)).data?.find((p) => p.id === printerId)?.spool ?? null;
  const live = loaded !== null && spool !== null && loaded.id === spool.spoolId ? loaded : null;

  async function confirm(): Promise<string | null> {
    const { data, error } = await api.POST('/api/printers/{id}/start-confirmation', {
      params: { path: { id: printerId } },
      body: {},
    });
    if (data === undefined)
      return errorMessage(error) ?? t`The server did not take the confirmation.`;
    void queryClient.invalidateQueries({ queryKey: SCHEDULER_DECISIONS_KEY });
    return null;
  }

  return (
    <ConfirmDialog
      title={t`Confirm the start on ${printerName}`}
      isOpen
      onClose={onClose}
      tone="brass"
      confirmIcon={Play}
      confirmLabel={t`Confirm start`}
      onConfirm={confirm}
    >
      <div className="flex flex-col gap-4 text-text">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="font-semibold">{plateName(start.plateName)}</span>
          <span className="text-muted">{t`From ${queueName(start.queue)}: it ${why}.`}</span>
        </div>
        {spool !== null && (
          <div className="flex flex-col gap-0.5">
            <span className="font-medium text-meta text-muted">{t`Loaded`}</span>
            {live === null ? (
              <span>{spool.label}</span>
            ) : (
              <SpoolLabel spool={live} left={live.remainingG} />
            )}
          </div>
        )}
        {lines.map((line) => (
          <p key={line} className="m-0">
            {line}
          </p>
        ))}
        <p className="m-0 text-muted">
          {t`The bed heats as soon as you confirm, if the scheduler still picks this plate.`}
        </p>
      </div>
    </ConfirmDialog>
  );
}
