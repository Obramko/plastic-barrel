import { Add, RecentlyViewed } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { can, useMe } from '../../app/session.ts';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { AddKitsDialog } from './AddKitsDialog.tsx';
import { Chip, LoadState, PartThumb, ROW, SearchBox, TH } from './bits.tsx';
import { LotCorrection } from './LotCorrection.tsx';
import { LotColours } from './PartDetail.tsx';
import {
  allLotsQuery,
  type Order,
  ordersQuery,
  type Part,
  partsQuery,
  type StockLot,
  stockQuery,
} from './queries.ts';

/** "Batch 3 of “Cat wands”", or a plain "A batch" while the orders load. */
export function useBatchName(orders: Order[] | undefined) {
  const { t } = useLingui();
  return (batchId: string): string => {
    for (const order of orders ?? []) {
      const batch = order.batches.find((candidate) => candidate.id === batchId);
      if (batch !== undefined) {
        const number = batch.number;
        const name = order.name;
        return t`Batch ${number} of “${name}”`;
      }
    }
    return t`A batch`;
  };
}

/**
 * The Stock page (spec 3.1, decision 10): lots per part and colour, with who holds them, corrections
 * and adding kits. The route is gone with the stock feature off.
 */
export function StockView() {
  const { t } = useLingui();
  const api = useApi();
  const me = useMe().data;
  const adjust = me != null && can(me, 'stock.adjust');
  const parts = useQuery(partsQuery(api));
  const stock = useQuery(stockQuery(api));
  const lots = useQuery(allLotsQuery(api));
  // Without orders.view the counts and batch names are left out (spec 6.2c).
  const orders = useQuery({ ...ordersQuery(api), enabled: me != null && can(me, 'orders.view') });
  const batchName = useBatchName(orders.data);
  const [search, setSearch] = useState('');
  const [hideEmpty, setHideEmpty] = useState(true);
  const [adding, setAdding] = useState(false);
  const [correcting, setCorrecting] = useState<{ part: Part; lot: StockLot } | null>(null);

  const needle = search.trim().toLocaleLowerCase();
  const listed = (parts.data ?? []).filter((part) => {
    if (part.archived) return false;
    if (needle !== '' && !part.name.toLocaleLowerCase().includes(needle)) return false;
    if (!hideEmpty) return true;
    const counts = stock.data?.find((row) => row.partId === part.id);
    return counts !== undefined && counts.free + counts.reserved > 0;
  });

  return (
    <>
      <PageHeader
        title={t`Stock`}
        summary={t`Printed parts waiting for an order, and parts held for one`}
        actions={
          adjust && (
            <Button variant="brass" onPress={() => setAdding(true)}>
              <Add size={16} aria-hidden="true" />
              <Trans>Add kits</Trans>
            </Button>
          )
        }
      />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <SearchBox
          label={t`Search parts`}
          value={search}
          onChange={setSearch}
          className="w-full max-w-80"
        />
        <Checkbox isSelected={hideEmpty} onChange={setHideEmpty}>
          <Trans>Hide parts with no stock</Trans>
        </Checkbox>
      </div>
      {parts.data === undefined || stock.data === undefined ? (
        <LoadState failed={parts.isError || stock.isError}>
          <Trans>Loading the stock…</Trans>
        </LoadState>
      ) : listed.length === 0 ? (
        <p className="m-0 max-w-prose text-muted">
          {needle !== '' ? (
            <Trans>No part matches the search.</Trans>
          ) : (
            <Trans>
              No parts in stock. Parts land here when a print makes more than a batch needs.
            </Trans>
          )}
        </p>
      ) : (
        <div className="flex flex-col gap-4">
          {listed.map((part) => (
            <PartLots
              key={part.id}
              part={part}
              counts={stock.data.find((row) => row.partId === part.id)}
              lots={(lots.data ?? []).filter((lot) => lot.partId === part.id)}
              batchName={batchName}
              onCorrect={adjust ? (lot) => setCorrecting({ part, lot }) : undefined}
            />
          ))}
        </div>
      )}
      <AddKitsDialog isOpen={adding} onClose={() => setAdding(false)} />
      {correcting !== null && (
        <LotCorrection
          part={correcting.part}
          lot={correcting.lot}
          heldBy={correcting.lot.batchId === null ? null : batchName(correcting.lot.batchId)}
          onClose={() => setCorrecting(null)}
        />
      )}
    </>
  );
}

function PartLots({
  part,
  counts,
  lots,
  batchName,
  onCorrect,
}: {
  part: Part;
  counts: { free: number; reserved: number } | undefined;
  lots: StockLot[];
  batchName: (batchId: string) => string;
  onCorrect: ((lot: StockLot) => void) | undefined;
}) {
  const { t } = useLingui();
  const dates = useDates();
  const name = part.name;
  const free = counts?.free ?? 0;
  const held = counts?.reserved ?? 0;
  return (
    <section
      aria-label={name}
      className="flex flex-col gap-3 rounded-surface border border-rule bg-surface p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <PartThumb imageId={part.imageId} />
          <h2 className="m-0 font-semibold text-label">
            <Link
              to="/parts/$partId"
              params={{ partId: part.id }}
              className="text-text no-underline hover:text-brass-hi"
            >
              {name}
            </Link>
          </h2>
        </div>
        <div className="flex items-center gap-4">
          <span className="flex flex-col items-end">
            <span className="font-semibold">{t`${free} free`}</span>
            <span className="text-meta text-muted">{t`${held} held by batches`}</span>
          </span>
          <Link
            to="/stock/$partId"
            params={{ partId: part.id }}
            aria-label={t`History of ${name}`}
            className="inline-flex size-11 items-center justify-center rounded-control text-muted hover:text-text"
          >
            <RecentlyViewed size={20} aria-hidden="true" />
          </Link>
        </div>
      </div>
      {lots.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse">
            <thead>
              <tr>
                <th className={TH}>
                  <Trans>Colour</Trans>
                </th>
                <th className={`${TH} text-right`}>
                  <Trans>Count</Trans>
                </th>
                <th className={TH}>
                  <Trans>Held by</Trans>
                </th>
                <th className={`${TH} hidden sm:table-cell`}>
                  <Trans>Added</Trans>
                </th>
                {onCorrect !== undefined && (
                  <th className={TH}>
                    <span className="sr-only">
                      <Trans>Correct</Trans>
                    </span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {lots.map((lot) => (
                <tr key={lot.id} className={ROW}>
                  <td className="px-3 py-2">
                    <LotColours part={part} lot={lot} />
                  </td>
                  <td className="mono px-3 py-2 text-right font-semibold">{lot.count}</td>
                  <td className="px-3 py-2">
                    {lot.batchId === null ? (
                      <Chip tone="brass">{t`Free`}</Chip>
                    ) : (
                      batchName(lot.batchId)
                    )}
                  </td>
                  <td className="hidden px-3 py-2 text-muted sm:table-cell">
                    {dates.format(new Date(lot.producedAt), { day: 'numeric', month: 'short' })}
                  </td>
                  {onCorrect !== undefined && (
                    <td className="px-3 py-2 text-right">
                      <Button variant="quiet" onPress={() => onCorrect(lot)}>
                        <Trans>Correct</Trans>
                      </Button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
