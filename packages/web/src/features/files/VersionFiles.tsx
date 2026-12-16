import { Document, Download } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { type Api, ApiError, useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { buttonClass } from '../../ui/Button.tsx';
import { Chip } from '../production/bits.tsx';

type VersionFilesBody =
  paths['/api/plate-versions/{id}/files']['get']['responses'][200]['content']['application/json'];

export function versionFilesQuery(api: Api, versionId: string) {
  return queryOptions({
    queryKey: ['plate-version-files', versionId],
    queryFn: async () => {
      const { data, response } = await api.GET('/api/plate-versions/{id}/files', {
        params: { path: { id: versionId } },
      });
      if (data === undefined)
        throw new ApiError('GET /api/plate-versions/{id}/files', response.status);
      return data;
    },
  });
}

/** "12.4 MB", or "9 KB" under a megabyte. */
export function useSize(): (bytes: number) => string {
  const { t, i18n } = useLingui();
  return (bytes) => {
    if (bytes < 1_000_000) {
      const kilobytes = i18n.number(Math.max(1, Math.round(bytes / 1000)));
      return t`${kilobytes} KB`;
    }
    const size = i18n.number(bytes / 1_000_000, { maximumFractionDigits: 1 });
    return t`${size} MB`;
  };
}

/** "Original 12.4 MB" and "For printers 12.4 MB": the downloads of a version's two gcode files. */
export function VersionDownloads({ files }: { files: VersionFilesBody }) {
  const { t } = useLingui();
  const size = useSize();
  const links: Array<{ label: string; file: VersionFilesBody['original'] }> = [
    { label: t`Original`, file: files.original },
    { label: t`For printers`, file: files.marked },
  ];
  return (
    <span className="flex flex-wrap gap-2">
      {links.map(({ label, file }) =>
        file === null ? null : (
          <a
            key={label}
            href={file.url}
            download
            className={`${buttonClass('plain')} min-h-9 px-3`}
          >
            <Download size={16} aria-hidden="true" />
            <span className="font-medium">{label}</span>{' '}
            <span className="text-muted">{size(file.sizeBytes)}</span>
          </a>
        ),
      )}
    </span>
  );
}

/** The downloads of one version in the versions table; a version without files says so. */
export function VersionFilesCell({
  versionId,
  fallback,
}: {
  versionId: string;
  fallback: React.ReactNode;
}) {
  const files = useQuery(versionFilesQuery(useApi(), versionId)).data;
  if (files === undefined || (files.original === null && files.marked === null))
    return <>{fallback}</>;
  return <VersionDownloads files={files} />;
}

/**
 * The current version's card on the plate page (M2b spec 2.5, frame `plate-files`): the thumbnail,
 * where the file came from, who linked it, its path on printers and the two downloads. A plate
 * with no version that can print shows its newest.
 */
export function CurrentVersionCard({
  plateName,
  version,
  isCurrent,
  isOn = null,
  action = null,
}: {
  plateName: string;
  version: { id: string; number: number };
  /** False when the plate has no version that can print and the card shows the newest. */
  isCurrent: boolean;
  /** How many printers hold the version, in words; null while it is not known. */
  isOn?: string | null;
  /** Beside the downloads: what can be done with the version. */
  action?: React.ReactNode;
}) {
  const { t } = useLingui();
  const dates = useDates();
  const files = useQuery(versionFilesQuery(useApi(), version.id)).data;
  const number = version.number;
  const headingId = `version-card-${version.id}`;
  const origin = files?.origin ?? null;
  const when =
    origin === null
      ? ''
      : dates.format(new Date(origin.receivedAt), {
          day: 'numeric',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
        });
  const slicer = origin?.slicer ?? t`An unknown slicer`;
  const cameFrom =
    origin === null
      ? null
      : origin.source === 'slicer' && origin.sentThrough !== null
        ? t`${slicer}, through the ${origin.sentThrough} address, ${when}`
        : origin.source === 'printer'
          ? t`${slicer}, taken from a printer, ${when}`
          : t`${slicer}, uploaded ${when}`;
  return (
    <section
      aria-labelledby={headingId}
      className="surface flex flex-col gap-4 rounded-surface p-4 desk:flex-row"
    >
      <span className="inline-flex size-30 shrink-0 items-center justify-center overflow-hidden rounded-control border border-rule bg-field text-muted">
        {files?.thumbnail == null ? (
          <Document size={32} aria-hidden="true" />
        ) : (
          <img
            src={files.thumbnail.url}
            alt={t`${plateName}, version ${number}`}
            className="size-full object-contain"
          />
        )}
      </span>
      <div className="flex min-w-0 flex-col gap-3">
        <h2 className="m-0 flex items-center gap-2 font-semibold text-label">
          <span id={headingId}>{t`Version ${number}`}</span>
          <Chip tone="brass">{isCurrent ? t`current` : t`newest`}</Chip>
        </h2>
        {files !== undefined && (
          <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            {cameFrom !== null && (
              <>
                <dt className="text-muted">
                  <Trans>Came from</Trans>
                </dt>
                <dd className="m-0">{cameFrom}</dd>
              </>
            )}
            {origin?.linkedBy != null && (
              <>
                <dt className="text-muted">
                  <Trans>Linked by</Trans>
                </dt>
                <dd className="m-0">{origin.linkedBy}</dd>
              </>
            )}
            <dt className="text-muted">
              <Trans>On printers as</Trans>
            </dt>
            <dd className="mono m-0 break-all">{files.printerPath}</dd>
            {isOn !== null && (
              <>
                <dt className="text-muted">
                  <Trans>Is on</Trans>
                </dt>
                <dd className="m-0">
                  <a href="#on-printers" className="text-brass-hi">
                    {isOn}
                  </a>
                </dd>
              </>
            )}
          </dl>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {action}
          {files !== undefined && <VersionDownloads files={files} />}
        </div>
        <p className="m-0 text-meta text-muted">
          <Trans>
            “For printers” is the original with one line added that tells the printer which version
            it prints.
          </Trans>
        </p>
      </div>
    </section>
  );
}
