import { DocumentImport, Upload as UploadIcon } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useApi } from '../../app/api.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { FilesNeedingAttention } from '../files/FilesNeedingAttention.tsx';
import { ImportFromPrinter } from '../files/ImportFromPrinter.tsx';
import { LinkFileDialog } from '../files/LinkFileDialog.tsx';
import { canPrintOnce, OneOffFiles } from '../files/OneOffFiles.tsx';
import { type OneOffFile, oneOffFilesQuery, waitingUploadsQuery } from '../files/queries.ts';
import {
  AlreadyDialog,
  FileDropZone,
  SendingProgress,
  UploadButton,
  useFileUploads,
} from '../files/UploadButton.tsx';
import { PrinterChooser } from '../printing/PrinterChooser.tsx';
import { PrintOnPrinter } from '../printing/PrintOnPrinter.tsx';
import { Chip } from './bits.tsx';
import { PlateBrowser } from './PlateBrowser.tsx';
import { type Part, platesQuery } from './queries.ts';

/** "Laser mouse ×2" for each part a version yields. */
export function yieldChips(yields: Record<string, number>, parts: readonly Part[] | undefined) {
  return Object.entries(yields).map(([partId, count]) => {
    const name = parts?.find((part) => part.id === partId)?.name ?? '…';
    return <Chip key={partId}>{`${name} ×${count}`}</Chip>;
  });
}

/** Print once of a one-off file: the printers of its profile, then the start dialog. */
function PrintOneOff({ file, onClose }: { file: OneOffFile; onClose: () => void }) {
  const { t } = useLingui();
  const name = file.originalName;
  return (
    <PrinterChooser
      title={t`Print ${name} once`}
      upload={{
        id: file.id,
        name,
        thumbnailUrl: file.thumbnailUrl,
        profileId: file.profile?.id ?? null,
        profileName: file.profile?.name ?? null,
      }}
      onClose={onClose}
    />
  );
}

/**
 * The plates screen (M2a spec 2.5, M2b spec 2.4): files sent here wait under "Files that need
 * attention" until someone links them to a plate, and one-off files printed without a plate sit under
 * "One-off files" (plain printing 4.1); below, the plates in a folder per printer profile
 * (`PlateBrowser`). A file chosen or dropped anywhere on the page opens "Link the file".
 */
export function PlatesView({
  linkId = null,
  profileId = null,
  printOnceId = null,
}: {
  linkId?: string | null;
  /** The printer profile's folder open; null at the top. */
  profileId?: string | null;
  /** A one-off file whose Print once opens with the page, as a notification's link asks. */
  printOnceId?: string | null;
}) {
  const { t } = useLingui();
  const api = useApi();
  const me = useMe().data;
  const navigate = useNavigate();
  const canUpload = me?.permissions.includes('files.upload') ?? false;
  const canConfirm = me?.permissions.includes('files.confirm') ?? false;
  const [importing, setImporting] = useState(false);
  const openLink = (id: string | null) =>
    void navigate({
      to: '/plates',
      search: {
        ...(profileId === null ? {} : { profile: profileId }),
        ...(id === null ? {} : { link: id }),
      },
    });
  const uploads = useFileUploads((id) => openLink(id));
  const canPrint = me?.permissions.includes('prints.start') ?? false;
  const [printing, setPrinting] = useState<{ versionId: string; plateId: string } | null>(null);
  const plates = useQuery(platesQuery(api));
  const waiting = useQuery({ ...waitingUploadsQuery(api), enabled: canConfirm });
  const oneOffs = useQuery(oneOffFilesQuery(api)).data;
  const [printingOnce, setPrintingOnce] = useState<OneOffFile | null>(null);
  /** Why a link's Print once did not open. */
  const [printOnceNotice, setPrintOnceNotice] = useState<string | null>(null);

  // A link to Print once opens it for that file, as the row's button would, then leaves the address
  // as the page's own. A file that is gone, prints now or cannot start gets a line instead.
  useEffect(() => {
    if (printOnceId === null || oneOffs === undefined) return;
    const file = oneOffs.find((entry) => entry.id === printOnceId);
    if (file === undefined) setPrintOnceNotice(t`This one-off file is no longer on the farm.`);
    else if (!canPrintOnce(file)) {
      const name = file.originalName;
      setPrintOnceNotice(t`${name} cannot be printed once now. Its row says why.`);
    } else if (canPrint) setPrintingOnce(file);
    void navigate({
      to: '/plates',
      search: profileId === null ? {} : { profile: profileId },
      replace: true,
    });
  }, [printOnceId, oneOffs, canPrint, profileId, navigate, t]);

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
      {printOnceNotice !== null && <Alert tone="info">{printOnceNotice}</Alert>}
      <OneOffFiles
        canPrint={canPrint}
        canConfirm={canConfirm}
        onPrint={setPrintingOnce}
        onLink={(file) => openLink(file.id)}
      />
      <PlateBrowser plates={plates.data} failed={plates.isError} profileId={profileId} />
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
      {printingOnce !== null && (
        <PrintOneOff file={printingOnce} onClose={() => setPrintingOnce(null)} />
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
