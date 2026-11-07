import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { useApi } from '../../app/api.ts';
import { modelsQuery, profilesQuery } from '../../app/models.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { PlateNameChoice, usePlateName } from '../files/PlateNameChoice.tsx';
import { versionFilesQuery } from '../files/VersionFiles.tsx';
import { filamentProfilesQuery, type Plate, partsQuery, productsQuery } from './queries.ts';

/** "Rename the plate": the names the link dialog proposes, built from the newest version. */
export function RenamePlateDialog({
  plate,
  onClose,
  onSubmit,
}: {
  plate: Plate;
  onClose: () => void;
  /** Answers why the name was refused, or null when it was saved. */
  onSubmit: (name: string) => Promise<string | null>;
}) {
  const { t } = useLingui();
  const api = useApi();
  const newest = plate.versions.at(-1);
  const parts = useQuery(partsQuery(api)).data ?? [];
  const products = useQuery(productsQuery(api)).data ?? [];
  const profiles = useQuery(profilesQuery(api)).data ?? [];
  const models = useQuery(modelsQuery(api)).data ?? [];
  const filaments = useQuery(filamentProfilesQuery(api)).data ?? [];
  const files = useQuery({
    ...versionFilesQuery(api, newest?.id ?? ''),
    enabled: newest !== undefined,
  }).data;
  const profile = profiles.find((entry) => entry.id === plate.printerProfileId);
  const partName = (id: string) => parts.find((part) => part.id === id)?.name ?? '';
  const partIds = Object.keys(newest?.yields ?? {});
  const number = newest?.number ?? 0;
  const pick = usePlateName({
    parts: partIds.map((id) => ({ name: partName(id), count: newest?.yields[id] ?? 0 })),
    products: products
      .filter(
        (product) =>
          !product.archived && product.lines.some((line) => partIds.includes(line.partId)),
      )
      .slice(0, 1)
      .map((product) => ({
        name: product.name,
        lines: product.lines.map((line) => ({
          name: partName(line.partId),
          quantity: line.quantity,
        })),
      })),
    fileName: (files?.origin?.fileName ?? '').replace(/\.gcode$/i, ''),
    fileLabel: t`file of version ${number}`,
    current: plate.name,
    facts: {
      model: models.find((model) => model.id === profile?.modelId)?.name ?? '',
      profile: profile?.name ?? '',
      nozzleDiameters: profile?.nozzleDiameters ?? [],
      nozzleType: profile?.nozzleType ?? null,
      materials: (newest?.slots ?? []).flatMap(
        (slot) => filaments.find((entry) => entry.id === slot.filamentProfileId)?.material ?? [],
      ),
    },
  });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    const refused = await onSubmit(pick.name.trim());
    setPending(false);
    if (refused === null) onClose();
    else setError(refused);
  }

  return (
    <Modal title={t`Rename the plate`} isOpen onOpenChange={(open) => !open && onClose()}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <PlateNameChoice pick={pick} label={t`Name`} />
        {newest !== undefined && (
          <p className="m-0 text-meta text-muted">
            <Trans>Proposals come from version {number}, the newest one.</Trans>
          </p>
        )}
        {error !== null && <Alert tone="error">{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="quiet" onPress={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button
            type="submit"
            variant="brass"
            isPending={pending}
            isDisabled={pick.name.trim() === ''}
          >
            <Trans>Save</Trans>
          </Button>
        </div>
      </form>
    </Modal>
  );
}
