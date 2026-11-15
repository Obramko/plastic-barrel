import { Play } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { errorMessage, useApi } from '../../app/api.ts';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { PlatePicture } from '../printing/PlatePicture.tsx';
import { hexOf, Swatch } from '../production/bits.tsx';
import { namedColoursQuery } from '../production/queries.ts';
import { Forecast, useConfirmationLines, usePlateName, useServedText } from './decisionText.tsx';
import { SCHEDULER_DECISIONS_KEY, type StartDecision } from './queries.ts';

export interface StartConfirmationProps {
  printerId: string;
  printerName: string;
  start: StartDecision;
  onClose: () => void;
}

/**
 * Confirms a start the scheduler holds for a person (`POST /api/printers/{id}/start-confirmation`):
 * the plate, its forecast, the loaded spool and why a person confirms it.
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
  const served = useServedText();
  const plateName = usePlateName();
  const lines = useConfirmationLines()(start);
  const named = useQuery(namedColoursQuery(api)).data ?? [];
  const { plate, loadedSpool: spool } = start;
  const hex = spool === null ? null : hexOf(spool.colour);
  const colourName =
    hex === null
      ? null
      : (named.find((colour) => colour.hex?.toLowerCase() === hex.toLowerCase())?.name ?? null);
  const grams = Math.round(plate.grams);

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
        <div className="flex items-start gap-3">
          <PlatePicture url={plate.thumbnailUrl} className="size-16" />
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="font-semibold">{plateName(plate.plateName)}</span>
            <span className="text-muted">{served(plate)}</span>
          </div>
        </div>
        <Forecast plate={plate} />
        {spool !== null && (
          <div className="flex flex-col gap-0.5">
            <span className="font-medium text-meta text-muted">{t`Loaded`}</span>
            <span className="inline-flex flex-wrap items-center gap-x-2">
              {hex !== null && <Swatch hexes={[hex]} />}
              <span>
                {colourName === null ? spool.material : t`${spool.material}, ${colourName}`}
              </span>
              <span className="text-muted">{t`the plate takes ${grams} g`}</span>
            </span>
          </div>
        )}
        {lines.map((line) => (
          <p key={line} className="m-0">
            {line}
          </p>
        ))}
        <p className="m-0 text-muted">
          {t`The bed heats as soon as you confirm. A better plate found later does not replace this one by itself.`}
        </p>
      </div>
    </ConfirmDialog>
  );
}
