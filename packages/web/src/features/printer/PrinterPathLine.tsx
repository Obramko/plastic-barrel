import { Trans } from '@lingui/react/macro';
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
      return data?.path ?? null;
    },
  });
  if (path.data == null) return null;
  return (
    <p className="m-0 flex min-w-0 flex-col gap-1">
      <span className="text-muted text-sm">
        <Trans>This printer’s path for the newest plate</Trans>
      </span>
      <code className="mono [overflow-wrap:anywhere]">{path.data}</code>
    </p>
  );
}
