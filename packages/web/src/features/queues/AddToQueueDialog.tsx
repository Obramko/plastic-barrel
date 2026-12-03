import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { Select } from '../../ui/Select.tsx';
import type { QueueCatalog } from './catalog.ts';
import { locationQueuesQuery, type Queue, type QueueRow } from './queries.ts';
import { useQueueName } from './queueText.ts';
import { rowTitle } from './RowLine.tsx';

/**
 * Adds a row from the same order to another queue (shared order counter spec 6.3b): the same plates
 * and colour rules, an optional cap, last in the queue chosen as a group of its own. The row it
 * starts from keeps everything it has; both draw on the order's counter.
 */
export function AddToQueueDialog({
  row,
  queue,
  catalog,
  onClose,
}: {
  row: QueueRow;
  queue: Queue;
  catalog: QueueCatalog;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const queueName = useQueueName();
  const parts = Object.keys(row.targets);
  const siblings = (
    useQuery({
      ...locationQueuesQuery(api, queue.owner.id),
      enabled: queue.owner.kind === 'location',
    }).data ?? []
  ).filter(
    (one) =>
      one.id !== queue.id &&
      // A queue with a row of this order for the same parts gets no second one (spec 6.2b).
      !one.rows.some(
        (other) =>
          other.orderId === row.orderId &&
          Object.keys(other.targets).sort().join() === [...parts].sort().join(),
      ),
  );
  const [queueId, setQueueId] = useState<string | null>(null);
  const into = siblings.find((one) => one.id === queueId) ?? siblings[0];
  const [caps, setCaps] = useState<Record<string, number | null>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function save(): Promise<void> {
    if (into === undefined) return;
    setError(null);
    setPending(true);
    const last = Math.max(0, ...into.rows.filter((one) => !one.done).map((one) => one.group));
    const { error: failure } = await api.POST('/api/queues/{id}/rows', {
      params: { path: { id: into.id } },
      body: {
        orderId: row.orderId,
        plateIds: row.plateIds,
        targets: Object.fromEntries(parts.map((partId) => [partId, caps[partId] ?? null])),
        rules: row.rules,
        group: { newAt: last + 1 },
      },
    });
    setPending(false);
    await queryClient.invalidateQueries({ queryKey: ['queues'] });
    if (failure !== undefined) {
      setError(errorMessage(failure) ?? t`The row was not added.`);
      return;
    }
    onClose();
  }

  const title = rowTitle(row, catalog);
  return (
    <Modal
      title={t`Add «${title}» to another queue`}
      isOpen
      onOpenChange={(open) => !open && onClose()}
    >
      <p className="m-0 max-w-prose">
        {t`A row of the same order, plates and colours goes last into the queue you choose. Both rows make the order’s parts together; this one keeps what it has.`}
      </p>
      {siblings.length === 0 && (
        <p className="m-0 text-muted">
          <Trans>Every other queue here has a row of this order for these parts already.</Trans>
        </p>
      )}
      <Select
        label={t`Into the queue`}
        value={into?.id ?? ''}
        onChange={setQueueId}
        options={siblings.map((one) => ({ id: one.id, label: queueName(one) }))}
      />
      {parts.map((partId) => (
        <NumberField
          key={partId}
          label={t`Not more than: ${catalog.partName(partId)}`}
          value={caps[partId] ?? Number.NaN}
          minValue={1}
          maxValue={1_000_000}
          onChange={(value) => setCaps({ ...caps, [partId]: Number.isNaN(value) ? null : value })}
          incrementLabel={t`More`}
          decrementLabel={t`Fewer`}
          description={t`Empty: until the order has them all.`}
        />
      ))}
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-col-reverse gap-2 border-rule border-t pt-4 desk:flex-row desk:justify-end">
        <Button onPress={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          variant="brass"
          isPending={pending}
          isDisabled={into === undefined}
          onPress={() => void save()}
        >
          <Trans>Add</Trans>
        </Button>
      </div>
    </Modal>
  );
}
