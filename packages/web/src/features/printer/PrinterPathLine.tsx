import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { platesQuery } from '../production/queries.ts';

/** The path this printer gets for the newest version of a plate of its profile (decision 12). */
export function PrinterPathLine({
  printerId,
  profileId,
}: {
  printerId: string;
  profileId: string | null;
}) {
  const { t, i18n } = useLingui();
  const api = useApi();
  const plate = useQuery(platesQuery(api)).data?.find(
    (candidate) => candidate.printerProfileId === profileId,
  );
  const versionId = plate?.versions.at(-1)?.id;
  const path = useQuery({
    queryKey: ['printer-path', printerId, versionId],
    enabled: versionId !== undefined,
    queryFn: async () => {
      const { data } = await api.GET('/api/printers/{id}/printer-path', {
        params: { path: { id: printerId }, query: { versionId: versionId ?? '' } },
      });
      return data ?? null;
    },
  });
  if (path.data == null) return null;
  const { path: printerPath, sharedFolder } = path.data;
  const ownerName = sharedFolder?.owner.name;
  const owns = sharedFolder?.owner.id === printerId;
  const sharers = new Intl.ListFormat(i18n.locale, { type: 'conjunction' }).format(
    sharedFolder?.sharers.map((sharer) => sharer.name) ?? [],
  );
  return (
    <p className="m-0 flex min-w-0 flex-col gap-1">
      <span className="text-muted text-sm">
        <Trans>This printer’s path for the newest plate</Trans>
      </span>
      <code className="mono [overflow-wrap:anywhere]">{printerPath}</code>
      {ownerName !== undefined && (
        <span className="text-meta text-muted">
          {owns
            ? t`The folder is shared with ${sharers}: this printer’s path prefix and file names apply there too.`
            : t`This printer uses the folder of ${ownerName}, so that printer’s path prefix and file names apply.`}
        </span>
      )}
    </p>
  );
}
