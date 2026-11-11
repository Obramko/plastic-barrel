import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { type Part, type Plate, platesQuery } from '../production/queries.ts';
import { PrinterChooser, versionToPrint } from './PrinterChooser.tsx';

interface PartPlate {
  plate: Plate;
  versionId: string;
  /** How many of the part one print gives. */
  gives: number;
}

/** The plates whose newest printable version gives the part, the most per print first. */
export function platesForPart(plates: Plate[], partId: string): PartPlate[] {
  return plates
    .flatMap((plate): PartPlate[] => {
      if (plate.archived) return [];
      const version = versionToPrint(plate);
      const gives = version?.yields[partId] ?? 0;
      return version !== null && gives > 0 ? [{ plate, versionId: version.id, gives }] : [];
    })
    .sort((a, b) => b.gives - a.gives || a.plate.name.localeCompare(b.plate.name));
}

/**
 * "Print" on a part's page: a plate that gives the part, a printer, then the usual start with its
 * usual allocation.
 */
export function PrintForPart({
  part,
  plateId,
  onClose,
}: {
  part: Pick<Part, 'id' | 'name'>;
  /** The plate chosen first, such as the one pressed under "Where it is used". */
  plateId?: string | undefined;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const plates = useQuery(platesQuery(api));
  const partName = part.name;
  const choices = platesForPart(plates.data ?? [], part.id).map(({ plate, versionId, gives }) => ({
    plateId: plate.id,
    versionId,
    profileId: plate.printerProfileId,
    // The count comes first: a long plate name is cut at the end of the field.
    label: t`${gives} per print · ${plate.name}`,
  }));
  return (
    <PrinterChooser
      title={t`Print ${partName}`}
      plates={choices}
      plateId={plateId}
      onClose={onClose}
      notice={
        plates.isError ? (
          <Alert tone="error">
            <Trans>Could not read the plates.</Trans>
          </Alert>
        ) : plates.data === undefined ? (
          <p role="status" className="m-0 text-muted">
            <Trans>Loading the plates…</Trans>
          </p>
        ) : (
          choices.length === 0 && (
            <p className="m-0 text-muted">
              <Trans>No plate gives this part.</Trans>
            </p>
          )
        )
      }
    />
  );
}
