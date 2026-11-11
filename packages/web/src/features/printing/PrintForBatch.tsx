import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { type Batch, type Plate, platesQuery } from '../production/queries.ts';
import { PrinterChooser, versionToPrint } from './PrinterChooser.tsx';

interface BatchPlate {
  plate: Plate;
  versionId: string;
  /** How many of the parts the batch lacks one print gives. */
  gives: number;
}

/** The plates whose newest printable version gives a part the batch lacks, the most useful first. */
export function platesForBatch(plates: Plate[], batch: Pick<Batch, 'parts'>): BatchPlate[] {
  return plates
    .flatMap((plate): BatchPlate[] => {
      if (plate.archived) return [];
      const version = versionToPrint(plate);
      if (version === null) return [];
      const gives = batch.parts.reduce(
        (sum, { partId, remaining }) => sum + Math.min(version.yields[partId] ?? 0, remaining),
        0,
      );
      return gives > 0 ? [{ plate, versionId: version.id, gives }] : [];
    })
    .sort((a, b) => b.gives - a.gives || a.plate.name.localeCompare(b.plate.name));
}

/**
 * "Print for this batch" (M2b spec 5.1): the plate, the printers that can print it first, then the
 * usual start with this order first.
 */
export function PrintForBatch({
  orderId,
  orderName,
  batch,
  onClose,
}: {
  orderId: string;
  orderName: string;
  batch: Batch;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const number = batch.number;
  const plates = useQuery(platesQuery(api));
  const choices = platesForBatch(plates.data ?? [], batch).map(({ plate, versionId, gives }) => ({
    plateId: plate.id,
    versionId,
    profileId: plate.printerProfileId,
    // The count comes first: a long plate name is cut at the end of the field.
    label: t`Gives ${gives} of what the batch lacks · ${plate.name}`,
  }));
  return (
    <PrinterChooser
      title={t`Print for batch ${number} of ${orderName}`}
      plates={choices}
      orderId={orderId}
      onClose={onClose}
      notice={
        <>
          {plates.isError && (
            <Alert tone="error">
              <Trans>Could not read the plates.</Trans>
            </Alert>
          )}
          {plates.data !== undefined && choices.length === 0 && (
            <Alert tone="warning">
              <Trans>No plate gives what this batch lacks.</Trans>
            </Alert>
          )}
        </>
      }
    />
  );
}
