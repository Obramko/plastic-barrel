import { useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { can, useMe } from '../../app/session.ts';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { useQueueCatalog } from './catalog.ts';
import {
  printerQueuesQuery,
  type Queue,
  type QueueRow,
  rowColourRefusalsQuery,
} from './queries.ts';
import { useQueueName } from './queueText.ts';
import { rowTitle } from './RowLine.tsx';

/**
 * The row a start of this plate counts for (spec 8.4, owner 24 November): the row asked for, or
 * the first open row in the printer's walk whose plates include it and whose colour rules its
 * loaded spool meets, as the scheduler reads them (spec 6.5). Rows of a paused order and done rows
 * do not count.
 */
export function useRowCandidate(
  printerId: string,
  plateId: string | null,
  rowId?: string,
): { row: QueueRow; queue: Queue } | null {
  const api = useApi();
  const me = useMe().data;
  const walk = useQuery({
    ...printerQueuesQuery(api, printerId),
    enabled: plateId !== null && me != null && can(me, 'queues.view'),
  });
  const refusals = useQuery({
    ...rowColourRefusalsQuery(api, printerId),
    enabled: plateId !== null && rowId === undefined && me != null && can(me, 'queues.view'),
  });
  const catalog = useQueueCatalog();
  if (walk.data === undefined || plateId === null) return null;
  // Until the refusals come the tick waits; if they cannot be read, every row counts as before.
  if (rowId === undefined && refusals.data === undefined && !refusals.isError) return null;
  const refused = new Set(refusals.data?.rowIds ?? []);
  const { own, location, ownOnly } = walk.data;
  const manual = (queue: Queue) => queue.preset === 'manual';
  const order = [
    ...own.filter(manual),
    ...(ownOnly ? [] : location.filter(manual)),
    ...own.filter((queue) => !manual(queue)),
    ...(ownOnly ? [] : location.filter((queue) => !manual(queue))),
  ];
  for (const queue of order) {
    for (const row of queue.rows) {
      if (rowId !== undefined ? row.id !== rowId : !row.plateIds.includes(plateId)) continue;
      if (row.done || refused.has(row.id)) continue;
      const state = catalog.order(row.orderId)?.state;
      if (row.orderId !== null && state !== undefined && state !== 'active') continue;
      return { row, queue };
    }
  }
  return null;
}

/** The tick "Count it for the row …" of the start window, with the row's queue, what is left and its order. */
export function RowCreditTick({
  candidate,
  locationName,
  checked,
  onChange,
}: {
  candidate: { row: QueueRow; queue: Queue };
  locationName: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const { t } = useLingui();
  const catalog = useQueueCatalog();
  const queueName = useQueueName();
  const { row, queue } = candidate;
  const order = catalog.order(row.orderId);
  const part = Object.values(row.progress)[0];
  const line = [
    `${queueName(queue)}, ${queue.owner.kind === 'location' ? locationName : t`its own queue`}`,
    part === undefined ? null : t`${part.left} left of ${part.target}`,
    order === undefined ? null : t`order «${order.name}»`,
  ]
    .filter((entry) => entry !== null)
    .join(' · ');
  return (
    <div className="flex flex-col">
      <Checkbox isSelected={checked} onChange={onChange}>
        {t`Count it for the row «${rowTitle(row, catalog)}»`}
      </Checkbox>
      <span className="pl-7 text-meta text-muted">{line}</span>
    </div>
  );
}
