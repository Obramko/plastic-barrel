import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { can, useMe } from '../../app/session.ts';
import { usersQuery } from '../access/queries.ts';
import { BackLink, Chip, LoadState, ROW, signed, TH } from './bits.tsx';
import { ordersQuery, partsQuery, stockMovementsQuery } from './queries.ts';
import { useBatchName } from './StockView.tsx';

/** One part's stock movements, newest first: every count on the Stock page is their sum. */
export function StockHistory({ partId }: { partId: string }) {
  const { t } = useLingui();
  const api = useApi();
  const dates = useDates();
  const me = useMe().data;
  const parts = useQuery(partsQuery(api));
  const movements = useQuery(stockMovementsQuery(api, partId));
  // Without orders.view the counts and batch names are left out (spec 6.2c).
  const orders = useQuery({ ...ordersQuery(api), enabled: me != null && can(me, 'orders.view') });
  // Names of other people need the right to see users; without it only your own name shows.
  const users = useQuery({ ...usersQuery(api), enabled: me != null && can(me, 'users.manage') });
  const batchName = useBatchName(orders.data);
  const part = parts.data?.find((candidate) => candidate.id === partId);
  const name = part?.name ?? '';
  const reasons: Record<string, string> = {
    printed: t`Printed`,
    reserved: t`Reserved`,
    released: t`Released`,
    boxed: t`Boxed`,
    corrected: t`Corrected`,
    cancelled: t`Order cancelled`,
    untracked: t`Not counted`,
  };
  // What a count was of: the whole part (F192), or the free parts or a batch's parts (F198).
  const countedText = (
    batchId: string | null,
    { from, to, scope }: { from: number; to: number; scope: 'part' | 'lot' },
  ): string => {
    if (scope === 'part') return t`in all: from ${from} to ${to}`;
    return batchId === null
      ? t`free: from ${from} to ${to}`
      : t`in the batch: from ${from} to ${to}`;
  };
  const who = (userId: string | null): string => {
    if (userId === null) return '';
    if (me != null && userId === me.id) return me.username;
    return users.data?.find((user) => user.id === userId)?.username ?? '';
  };

  return (
    <>
      <BackLink to="/stock">
        <Trans>Stock</Trans>
      </BackLink>
      <PageHeader
        title={part === undefined ? t`History` : t`History: ${name}`}
        summary={t`Every count on the stock page is the sum of these lines.`}
      />
      {movements.data === undefined ? (
        <LoadState failed={movements.isError}>
          <Trans>Loading the history…</Trans>
        </LoadState>
      ) : movements.data.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>Nothing has moved yet.</Trans>
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table aria-label={t`History`} className="w-full border-collapse">
            <thead>
              <tr>
                <th className={TH}>
                  <Trans>When</Trans>
                </th>
                <th className={TH}>
                  <Trans>Reason</Trans>
                </th>
                <th className={`${TH} text-right`}>
                  <Trans>Count</Trans>
                </th>
                <th className={TH}>
                  <Trans>For</Trans>
                </th>
                <th className={TH}>
                  <Trans>Who</Trans>
                </th>
                <th className={TH}>
                  <Trans>Note</Trans>
                </th>
              </tr>
            </thead>
            <tbody>
              {movements.data.map((movement) => (
                <tr key={movement.id} className={ROW}>
                  <td className="whitespace-nowrap px-3 py-2">
                    {dates.format(new Date(movement.at), { day: 'numeric', month: 'short' })}
                  </td>
                  <td className="px-3 py-2">
                    {movement.counted === null ? (
                      <Chip>{reasons[movement.reason] ?? movement.reason}</Chip>
                    ) : (
                      <span className="flex flex-wrap items-center gap-2">
                        <Chip>{t`Counted`}</Chip>
                        <span className="whitespace-nowrap text-muted">
                          {countedText(movement.batchId, movement.counted)}
                        </span>
                      </span>
                    )}
                  </td>
                  <td
                    className={`mono px-3 py-2 text-right font-semibold ${movement.delta < 0 ? 'text-err' : 'text-done'}`}
                  >
                    {signed(movement.delta)}
                  </td>
                  <td className="px-3 py-2">
                    {movement.batchId === null ? t`free stock` : batchName(movement.batchId)}
                  </td>
                  <td className="px-3 py-2">{who(movement.userId)}</td>
                  <td className="px-3 py-2 text-muted">{movement.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
