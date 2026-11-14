import {
  ChevronRight,
  DocumentImport,
  Upload as UploadIcon,
  WarningAlt,
} from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useApi } from '../../app/api.ts';
import { profilesQuery } from '../../app/models.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { FilesNeedingAttention } from '../files/FilesNeedingAttention.tsx';
import { ImportFromPrinter } from '../files/ImportFromPrinter.tsx';
import { LinkFileDialog } from '../files/LinkFileDialog.tsx';
import { waitingUploadsQuery } from '../files/queries.ts';
import {
  AlreadyDialog,
  FileDropZone,
  SendingProgress,
  UploadButton,
  useFileUploads,
} from '../files/UploadButton.tsx';
import { PrintOnPrinter } from '../printing/PrintOnPrinter.tsx';
import { Chip, LoadState, ROW, SearchBox, TH, useHassleOptions } from './bits.tsx';
import { type Part, type Plate, partsQuery, platesQuery } from './queries.ts';

/** "Laser mouse ×2" for each part a version yields. */
export function yieldChips(yields: Record<string, number>, parts: readonly Part[] | undefined) {
  return Object.entries(yields).map(([partId, count]) => {
    const name = parts?.find((part) => part.id === partId)?.name ?? '…';
    return <Chip key={partId}>{`${name} ×${count}`}</Chip>;
  });
}

/** Whether any version of the plate leaves a colour of a part without a slot. */
export function hasUnmapped(plate: Plate): boolean {
  return plate.versions.some((version) => version.unmapped.length > 0);
}

/**
 * The plates screen (M2a spec 2.5, M2b spec 2.4): files sent here wait under "Files that need
 * attention" until someone links them to a plate; below, every plate with what it yields, its
 * printer profile and how many versions it has. A file chosen or dropped anywhere on the page opens
 * "Link the file".
 */
export function PlatesView({ linkId = null }: { linkId?: string | null }) {
  const { t } = useLingui();
  const api = useApi();
  const me = useMe().data;
  const navigate = useNavigate();
  const canUpload = me?.permissions.includes('files.upload') ?? false;
  const canConfirm = me?.permissions.includes('files.confirm') ?? false;
  const [importing, setImporting] = useState(false);
  const openLink = (id: string | null) =>
    void navigate({ to: '/plates', search: id === null ? {} : { link: id } });
  const uploads = useFileUploads((id) => openLink(id));
  const canPrint = me?.permissions.includes('prints.start') ?? false;
  const [printing, setPrinting] = useState<{ versionId: string; plateId: string } | null>(null);
  const plates = useQuery(platesQuery(api));
  const waiting = useQuery({ ...waitingUploadsQuery(api), enabled: canConfirm });
  const parts = useQuery(partsQuery(api));
  const printerProfiles = useQuery(profilesQuery(api));
  const [search, setSearch] = useState('');
  const hassleOptions = useHassleOptions();
  const [archived, setArchived] = useState(false);

  const needle = search.trim().toLocaleLowerCase();
  const listed = (plates.data ?? []).filter(
    (plate) =>
      plate.archived === archived &&
      (needle === '' || plate.name.toLocaleLowerCase().includes(needle)),
  );

  return (
    <FileDropZone enabled={canUpload} onFiles={(files) => void uploads.send(files)}>
      <PageHeader
        title={t`Plates`}
        summary={
          <span>{t`Slice in your slicer, send the file here, then link it to a plate`}</span>
        }
        actions={
          canUpload && (
            <div className="flex flex-wrap gap-2">
              {canConfirm && (
                <Button onPress={() => setImporting(true)}>
                  <DocumentImport size={16} aria-hidden="true" />
                  <Trans>Import from a printer</Trans>
                </Button>
              )}
              <UploadButton
                isPending={uploads.sending}
                onFiles={(files) => void uploads.send(files)}
              />
            </div>
          )
        }
      />
      {canUpload && (
        <p className="m-0 flex items-center gap-3 rounded-surface border border-control-edge border-dashed px-4 py-3 text-muted">
          <UploadIcon size={18} aria-hidden="true" />
          <Trans>Or drop gcode files anywhere on this page</Trans>
        </p>
      )}
      {uploads.progress !== null && <SendingProgress sending={uploads.progress} />}
      {uploads.problems.length > 0 && (
        <Alert tone="error">
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {uploads.problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </Alert>
      )}
      <FilesNeedingAttention canConfirm={canConfirm} onLink={(upload) => openLink(upload.id)} />
      <h2 className="m-0 font-semibold text-label">
        <Trans>Plates</Trans>
      </h2>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <SearchBox
          label={t`Search plates`}
          value={search}
          onChange={setSearch}
          className="w-full max-w-80"
        />
        <Checkbox isSelected={archived} onChange={setArchived}>
          <Trans>Show archived</Trans>
        </Checkbox>
      </div>
      {plates.data === undefined ? (
        <LoadState failed={plates.isError}>
          <Trans>Loading the plates…</Trans>
        </LoadState>
      ) : listed.length === 0 ? (
        <p className="m-0 max-w-prose text-muted">
          {needle !== '' ? (
            <Trans>No plate matches the search.</Trans>
          ) : archived ? (
            <Trans>No plate is archived.</Trans>
          ) : (
            <Trans>No plates yet. A plate is made from a file sliced in your slicer.</Trans>
          )}
        </p>
      ) : (
        <table className="w-full border-collapse">
          <thead>
            <tr>
              <th className={TH}>
                <Trans>Plate</Trans>
              </th>
              <th className={`${TH} hidden sm:table-cell`}>
                <Trans>Yields</Trans>
              </th>
              <th className={`${TH} hidden sm:table-cell`}>
                <Trans>Printer profile</Trans>
              </th>
              <th className={`${TH} text-right`}>
                <Trans>Versions</Trans>
              </th>
            </tr>
          </thead>
          <tbody>
            {listed.map((plate) => (
              <tr key={plate.id} className={ROW}>
                <td className="px-3 py-2">
                  <Link
                    to="/plates/$plateId"
                    params={{ plateId: plate.id }}
                    className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 text-text no-underline hover:text-brass-hi"
                  >
                    <span className="font-medium">{plate.name}</span>
                    {plate.hassle !== 'normal' && (
                      <HassleMark hassle={plate.hassle} options={hassleOptions} />
                    )}
                    {hasUnmapped(plate) && (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-check/40 px-2.5 text-check text-meta">
                        <WarningAlt size={14} aria-hidden="true" />
                        <Trans>does not say which slot prints a new colour</Trans>
                      </span>
                    )}
                  </Link>
                </td>
                <td className="hidden px-3 py-2 sm:table-cell">
                  <span className="flex flex-wrap gap-1">
                    {yieldChips(plate.versions.at(-1)?.yields ?? {}, parts.data)}
                  </span>
                </td>
                <td className="hidden px-3 py-2 sm:table-cell">
                  {printerProfiles.data?.find((entry) => entry.id === plate.printerProfileId)
                    ?.name ?? '…'}
                </td>
                <td className="px-3 py-2">
                  <span className="flex items-center justify-end gap-3">
                    <span className="mono">{plate.versions.length}</span>
                    <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-muted" />
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {linkId !== null && canConfirm && (
        <LinkFileDialog
          uploadId={linkId}
          onDone={(done) => {
            const wantsPrint = waiting.data?.find((upload) => upload.id === linkId)?.printRequested;
            if (done === null) openLink(null);
            else if (wantsPrint === true && canPrint) {
              openLink(null);
              setPrinting(done);
            } else void navigate({ to: '/plates/$plateId', params: { plateId: done.plateId } });
          }}
        />
      )}
      {printing !== null && (
        <PrintOnPrinter
          versionId={printing.versionId}
          profileId={
            plates.data?.find((plate) => plate.id === printing.plateId)?.printerProfileId ?? null
          }
          onClose={() => {
            const { plateId } = printing;
            setPrinting(null);
            void navigate({ to: '/plates/$plateId', params: { plateId } });
          }}
        />
      )}
      {importing && <ImportFromPrinter onClose={() => setImporting(false)} />}
      <AlreadyDialog
        already={uploads.already}
        thumbnailUrl={null}
        onClose={uploads.closeAlready}
        onOpenPlate={(() => {
          const plate = plates.data?.find((p) => p.name === uploads.already?.plateName);
          return plate === undefined
            ? null
            : () => {
                uploads.closeAlready();
                void navigate({ to: '/plates/$plateId', params: { plateId: plate.id } });
              };
        })()}
      />
    </FileDropZone>
  );
}

/** A calm or hassle plate's level as a chip in the list; a normal plate has none. */
function HassleMark({
  hassle,
  options,
}: {
  hassle: Plate['hassle'];
  options: ReturnType<typeof useHassleOptions>;
}) {
  const label = options.find((option) => option.id === hassle)?.label;
  return label === undefined ? null : <Chip>{label}</Chip>;
}
