import { Document, TrashCan } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { useClock } from '../../app/clock.ts';
import { profilesQuery } from '../../app/models.ts';
import { can, useMe } from '../../app/session.ts';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { ProgressBar } from '../../ui/ProgressBar.tsx';
import { LoadState } from '../production/bits.tsx';
import { platesQuery } from '../production/queries.ts';
import { ReasonChips, useOrigin, useSummary } from './describe.tsx';
import { useProgressLine } from './PrintersWithFiles.tsx';
import {
  IMPORTS_KEY,
  type ImportJob,
  importsQuery,
  UPLOADS_KEY,
  type Upload,
  waitingUploadsQuery,
} from './queries.ts';

/** A file's thumbnail at the size of a list row, or a document icon when it has none. */
export function FileThumb({ url, size = 44 }: { url: string | null; size?: number }) {
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center overflow-hidden rounded-control border border-rule bg-field text-muted"
      style={{ width: size, height: size }}
    >
      {url === null ? (
        <Document size={20} aria-hidden="true" />
      ) : (
        <img src={url} alt="" className="size-full object-contain" />
      )}
    </span>
  );
}

/**
 * The files that wait for a person, on the plates screen (M2b spec 2.4, screens README 1): where
 * each came from, what the manager makes of it and its reasons, with "Link…" and "Discard" for
 * people with `files.confirm`.
 */
export function FilesNeedingAttention({
  canConfirm,
  onLink,
}: {
  canConfirm: boolean;
  onLink: (upload: Upload) => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const uploads = useQuery(waitingUploadsQuery(api));
  const plates = useQuery(platesQuery(api)).data;
  const profiles = useQuery(profilesQuery(api)).data;
  const origin = useOrigin();
  const summary = useSummary();
  const [discarding, setDiscarding] = useState<Upload | null>(null);
  const me = useMe().data;
  const imports = useQuery({
    ...importsQuery(api),
    enabled: me != null && can(me, 'files.upload'),
  }).data;
  const running = (imports ?? []).filter((job) => job.state === 'running');

  const profileName = (id: string | null) => profiles?.find((p) => p.id === id)?.name ?? null;
  const plateName = (upload: Upload) =>
    plates?.find((plate) => plate.id === upload.proposal.plateId)?.name ?? null;

  if (uploads.data === undefined) {
    return (
      <LoadState failed={uploads.isError}>
        <Trans>Loading the files that need attention…</Trans>
      </LoadState>
    );
  }
  if (uploads.data.length === 0 && running.length === 0) return null;
  return (
    <section aria-labelledby="files-attention" className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 id="files-attention" className="m-0 flex items-center gap-3 font-semibold text-label">
          <Trans>Files that need attention</Trans>
          <span className="mono inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-check/20 px-1.5 text-check text-meta">
            {uploads.data.length + running.length}
          </span>
        </h2>
        <p className="m-0 max-w-prose text-muted">
          <Trans>
            A file waits here until someone links it to a plate. A waiting file cannot be printed.
          </Trans>
        </p>
      </div>
      <ul className="m-0 flex list-none flex-col p-0">
        {running.map((job) => (
          <ImportRow key={job.id} job={job} />
        ))}
        {uploads.data.map((upload) => (
          <li
            key={upload.id}
            className="flex flex-col gap-3 border-rule border-t py-4 desk:flex-row desk:items-center desk:justify-between"
          >
            <div className="flex min-w-0 gap-3">
              <FileThumb url={upload.thumbnailUrl} />
              <div className="flex min-w-0 flex-col gap-1">
                <span className="mono break-all">{upload.originalName}</span>
                <span className="text-meta text-muted">{origin(upload, profileName)}</span>
                <span>{summary(upload, plateName(upload))}</span>
                <ReasonChips upload={upload} />
              </div>
            </div>
            {canConfirm && (
              <div className="flex shrink-0 items-center justify-end gap-2">
                <Button variant="quiet" onPress={() => setDiscarding(upload)}>
                  <Trans>Discard</Trans>
                </Button>
                <Button variant="brass" onPress={() => onLink(upload)}>
                  {upload.printRequested ? t`Link and print…` : t`Link…`}
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      <DiscardDialog
        upload={discarding}
        onClose={() => setDiscarding(null)}
        onDiscard={async (upload) => {
          const { error } = await api.POST('/api/uploads/{id}/discard', {
            params: { path: { id: upload.id } },
          });
          if (error !== undefined) return errorMessage(error) ?? t`Could not discard the file.`;
          await queryClient.invalidateQueries({ queryKey: UPLOADS_KEY });
          return null;
        }}
      />
    </section>
  );
}

/** A file on its way from a printer (frame `dist-import`): the manager has not read it yet. */
function ImportRow({ job }: { job: ImportJob }) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const clock = useClock();
  const line = useProgressLine();
  const { name, printerName, sentBytes, totalBytes } = job;
  const elapsedS = (clock.now().getTime() - new Date(job.startedAt).getTime()) / 1000;
  return (
    <li className="flex flex-col gap-3 border-rule border-t py-4 desk:flex-row desk:items-center desk:justify-between">
      <div className="flex min-w-0 flex-1 gap-3">
        <FileThumb url={null} />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <span className="mono break-all">{name}</span>
          <span className="text-meta text-muted">{t`Taking it from ${printerName}`}</span>
          {totalBytes > 0 && (
            <>
              <ProgressBar
                label={t`Taking ${name} from ${printerName}`}
                value={sentBytes / totalBytes}
              />
              <span className="text-meta">
                {line(sentBytes, totalBytes, elapsedS > 0 ? sentBytes / elapsedS : null)}
              </span>
            </>
          )}
        </div>
      </div>
      <Button
        variant="quiet"
        className="self-end desk:self-center"
        onPress={async () => {
          await api.POST('/api/imports/{id}/cancel', { params: { path: { id: job.id } } });
          await queryClient.invalidateQueries({ queryKey: IMPORTS_KEY });
        }}
      >
        <Trans>Cancel</Trans>
      </Button>
    </li>
  );
}

/** Asks once before a waiting file is discarded (frame `files-discard`). */
export function DiscardDialog({
  upload,
  onClose,
  onDiscard,
}: {
  upload: Pick<Upload, 'id' | 'originalName'> | null;
  onClose: () => void;
  onDiscard: (upload: Pick<Upload, 'id' | 'originalName'>) => Promise<string | null>;
}) {
  const { t } = useLingui();
  const name = upload?.originalName ?? '';
  return (
    <ConfirmDialog
      title={t`Discard ${name}?`}
      isOpen={upload !== null}
      onClose={onClose}
      confirmLabel={t`Discard the file`}
      confirmIcon={TrashCan}
      onConfirm={() => (upload === null ? Promise.resolve(null) : onDiscard(upload))}
    >
      <Trans>
        The file leaves the list and the farm deletes its copy. No plate or version changes.
      </Trans>
    </ConfirmDialog>
  );
}
