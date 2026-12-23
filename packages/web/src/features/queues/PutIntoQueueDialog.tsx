import { Time } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { locationsQuery } from '../../app/locations.ts';
import { useDuration } from '../../app/units.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { Select } from '../../ui/Select.tsx';
import { nearestDeadline } from '../production/orderDates.ts';
import { ORDERS_KEY, type Order } from '../production/queries.ts';
import { printableVersion, type QueueCatalog } from './catalog.ts';
import { locationQueuesQuery, QUEUES_KEY } from './queries.ts';
import { useQueueName } from './queueText.ts';
import { usePriorityOptions } from './RowDialog.tsx';

interface Proposed {
  key: string;
  partIds: string[];
  plateIds: string[];
}

/**
 * The rows an order would get: one per set of parts its plates make, each with the plates that make
 * exactly that set, the one that gives the most first (spec 9.3).
 */
function proposeRows(order: Order, catalog: QueueCatalog): Proposed[] {
  const needed = new Set(order.needs.filter((need) => need.left > 0).map((need) => need.partId));
  const rows = new Map<string, Proposed & { gives: Map<string, number> }>();
  for (const plate of catalog.plates) {
    if (plate.archived || plate.service) continue;
    const version = printableVersion(plate);
    if (version === null) continue;
    const parts = Object.entries(version.yields)
      .filter(([, count]) => count > 0)
      .map(([partId]) => partId)
      .sort();
    if (parts.length === 0 || !parts.every((partId) => needed.has(partId))) continue;
    const key = parts.join(',');
    const row = rows.get(key) ?? {
      key,
      partIds: parts,
      plateIds: [] as string[],
      gives: new Map<string, number>(),
    };
    row.plateIds.push(plate.id);
    row.gives.set(
      plate.id,
      Object.values(version.yields).reduce((sum, count) => sum + count, 0),
    );
    rows.set(key, row);
  }
  return [...rows.values()].map(({ gives, ...row }) => ({
    ...row,
    plateIds: [...row.plateIds].sort((a, b) => (gives.get(b) ?? 0) - (gives.get(a) ?? 0)),
  }));
}

/**
 * "Put into queue" from an order's page (scheduler rethink spec 9.3, owner 24 November): where and
 * which queue, one priority for all the order's rows, a row per set of parts with its plates ticked as
 * variants and the count left, and a rough forecast.
 */
export function PutIntoQueueDialog({
  order,
  catalog,
  onClose,
}: {
  order: Order;
  catalog: QueueCatalog;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const dates = useDates();
  const deadline = nearestDeadline(order);
  const duration = useDuration();
  const queueName = useQueueName();
  const priority = usePriorityOptions();
  const locations = useQuery(locationsQuery(api));
  const [locationId, setLocationId] = useState<string | null>(null);
  const location = locationId ?? locations.data?.[0]?.id ?? null;
  const queues = useQuery({
    ...locationQueuesQuery(api, location ?? ''),
    enabled: location !== null,
  });
  const [queueId, setQueueId] = useState<string | null>(null);
  const day = queues.data?.find((queue) => queue.preset === 'day') ?? queues.data?.[0];
  const queue = queues.data?.find((candidate) => candidate.id === queueId) ?? day;
  const options = queue === undefined ? [] : priority(queue, catalog);
  const [groupKey, setGroupKey] = useState<string | null>(null);
  const group = groupKey ?? options.at(-1)?.id ?? '';
  const proposed = proposeRows(order, catalog);
  const [ticked, setTicked] = useState<Record<string, string[]>>({});
  /** The cap of each part by row, "not more than N from this queue"; empty for none (spec 6.2a). */
  const [counts, setCounts] = useState<Record<string, number | null>>({});
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const leftOf = (partId: string) => order.needs.find((need) => need.partId === partId)?.left ?? 0;
  /** The parts this order already has a row for in the chosen queue (spec 6.2b). */
  const queued = new Set(
    (queue?.rows ?? [])
      .filter((row) => row.orderId === order.id)
      .flatMap((row) => Object.keys(row.targets)),
  );
  const already = (row: Proposed) => row.partIds.every((partId) => queued.has(partId));
  const rows = proposed
    .filter((row) => !already(row))
    .map((row) => ({
      plateIds: ticked[row.key] ?? row.plateIds,
      targets: Object.fromEntries(
        row.partIds.map((partId) => [partId, counts[`${row.key}:${partId}`] ?? null]),
      ),
    }))
    .filter(
      (row) =>
        row.plateIds.length > 0 && Object.values(row.targets).every((n) => n === null || n > 0),
    );
  /** The forecast takes an empty cap as what the order still needs. */
  const previewRows = rows.map((row) => ({
    ...row,
    targets: Object.fromEntries(
      Object.entries(row.targets).map(([partId, n]) => [partId, n ?? leftOf(partId)]),
    ),
  }));
  const forecast = useQuery({
    queryKey: [...QUEUES_KEY, 'preview', order.id, queue?.id, previewRows],
    enabled: queue !== undefined && rows.length > 0,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data } = await api.POST('/api/orders/{id}/queue/preview', {
        params: { path: { id: order.id } },
        body: { queueId: queue?.id ?? '', rows: previewRows },
      });
      return data ?? null;
    },
  });

  async function save() {
    if (queue === undefined) return;
    setPending(true);
    setError(null);
    try {
      const choice = options.find((option) => option.id === group)?.choice ?? { newAt: 1 };
      const { error: failure } = await api.POST('/api/orders/{id}/queue', {
        params: { path: { id: order.id } },
        body: { queueId: queue.id, group: choice, rows },
      });
      if (failure !== undefined) {
        setError(errorMessage(failure) ?? t`The order was not put into the queue.`);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: QUEUES_KEY });
      await queryClient.invalidateQueries({ queryKey: ORDERS_KEY });
      onClose();
    } finally {
      setPending(false);
    }
  }

  const data = forecast.data;
  return (
    <Modal title={t`Put into queue`} isOpen onOpenChange={(open) => !open && onClose()} wide>
      <p className="m-0 text-muted">
        <Trans>
          Each set of parts becomes a row. Its ticked plates become its variants. The colour comes
          from the order.
        </Trans>
      </p>
      <div className="grid gap-4 desk:grid-cols-2">
        <Select
          label={t`Where`}
          layout="stacked"
          labelSize="small"
          value={location ?? ''}
          onChange={(id) => {
            setLocationId(id);
            setQueueId(null);
            setGroupKey(null);
          }}
          options={(locations.data ?? []).map((entry) => ({ id: entry.id, label: entry.name }))}
        />
        <Select
          label={t`Queue`}
          layout="stacked"
          labelSize="small"
          value={queue?.id ?? ''}
          onChange={(id) => {
            setQueueId(id);
            setGroupKey(null);
          }}
          options={(queues.data ?? []).map((entry) => ({ id: entry.id, label: queueName(entry) }))}
        />
      </div>
      <Select
        label={t`Priority`}
        layout="stacked"
        labelSize="small"
        value={group}
        onChange={setGroupKey}
        options={options.map(({ id, label }) => ({ id, label }))}
        description={t`All the order’s rows go into this group, with equal priority.`}
      />
      {proposed.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>No plate makes what the order still needs. Add one to the catalog first.</Trans>
        </p>
      ) : (
        proposed.map((row) => {
          const chosen = ticked[row.key] ?? row.plateIds;
          return (
            <div key={row.key} className="flex flex-col gap-2 border-rule border-t pt-4">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <span className="font-medium text-label">
                  {row.partIds.map((partId) => catalog.partName(partId)).join(', ')}
                </span>
                {already(row) ? (
                  <span className="text-meta text-muted">
                    {t`Already in ${queue === undefined ? '' : queueName(queue)}`}
                  </span>
                ) : (
                  <div className="flex flex-wrap gap-3">
                    {row.partIds.map((partId) => (
                      <NumberField
                        key={partId}
                        label={t`Not more than: ${catalog.partName(partId)}`}
                        labelSize="small"
                        minValue={0}
                        maxValue={1_000_000}
                        value={counts[`${row.key}:${partId}`] ?? Number.NaN}
                        onChange={(value) =>
                          setCounts({
                            ...counts,
                            [`${row.key}:${partId}`]: Number.isNaN(value) ? null : value,
                          })
                        }
                        description={t`Empty: until the order has them all.`}
                        incrementLabel={t`More`}
                        decrementLabel={t`Fewer`}
                      />
                    ))}
                  </div>
                )}
              </div>
              <ol className="m-0 flex list-none flex-col p-0">
                {row.plateIds.map((plateId) => {
                  const plate = catalog.plate(plateId);
                  return (
                    <li key={plateId}>
                      <Checkbox
                        isSelected={chosen.includes(plateId)}
                        onChange={(on) =>
                          setTicked({
                            ...ticked,
                            [row.key]: on
                              ? row.plateIds.filter((id) => id === plateId || chosen.includes(id))
                              : chosen.filter((id) => id !== plateId),
                          })
                        }
                      >
                        <span className="flex flex-col">
                          <span>{plate?.name}</span>
                          <span className="text-meta text-muted">
                            {plate?.profileName}
                            {plate?.printS != null && ` · ${duration(plate.printS)}`}
                          </span>
                        </span>
                      </Checkbox>
                    </li>
                  );
                })}
              </ol>
            </div>
          );
        })
      )}
      {data != null && rows.length > 0 && (
        <div className="flex flex-col gap-1 border-rule border-t pt-4">
          <span className="flex items-center gap-1.5 font-medium text-label">
            <Time size={16} aria-hidden="true" />
            <Trans>Rough forecast</Trans>
          </span>
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-muted">
            <li>{t`${data.plates} plates, ${duration(data.printS)} of printing`}</li>
            {data.startsAt !== null && (
              <li>
                {t`Starts after what the queue already holds, ≈ ${dates.format(new Date(data.startsAt), { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`}
              </li>
            )}
            <li>
              {data.endsAt === null
                ? t`Ends beyond the presence that is known`
                : t`Ends ≈ ${dates.format(new Date(data.endsAt), { weekday: 'short', day: 'numeric', month: 'short' })}`}
              {deadline !== null &&
                `; ${t`the deadline is ${dates.format(new Date(deadline), { day: 'numeric', month: 'short' })}`}`}
            </li>
          </ul>
        </div>
      )}
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-col-reverse gap-2 border-rule border-t pt-4 desk:flex-row desk:justify-end">
        <Button onPress={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          variant="brass"
          isPending={pending}
          isDisabled={queue === undefined || rows.length === 0}
          onPress={() => void save()}
        >
          <Trans>Put into queue</Trans>
        </Button>
      </div>
    </Modal>
  );
}
