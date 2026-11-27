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
 * Splits a row (rethink spec 11.7d): a number of parts out of what it still has to make go into a
 * new row of the same order, in another queue of the location or the same one, last, as a group of
 * its own. A row of several parts gives each part the same share, rounded up.
 */
export function SplitDialog({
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
  const first = parts[0] ?? '';
  const left = row.progress[first]?.left ?? 0;
  const target = row.targets[first] ?? 0;
  // The row keeps at least one part to make, or what it has made.
  const most = Math.min(left, target - 1);
  const [count, setCount] = useState(Math.min(most, Math.max(1, Math.round(left / 2))));
  const [queueId, setQueueId] = useState(queue.id);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const siblings = useQuery({
    ...locationQueuesQuery(api, queue.owner.id),
    enabled: queue.owner.kind === 'location',
  }).data ?? [queue];

  async function save(): Promise<void> {
    setError(null);
    setPending(true);
    const share = target === 0 ? 0 : count / target;
    const take = Object.fromEntries(
      parts.map((partId) => [
        partId,
        partId === first ? count : Math.ceil((row.targets[partId] ?? 0) * share),
      ]),
    );
    const { error: failure } = await api.POST('/api/queue-rows/{id}/split', {
      params: { path: { id: row.id } },
      body: { queueId, parts: take },
    });
    setPending(false);
    await queryClient.invalidateQueries({ queryKey: ['queues'] });
    if (failure !== undefined) {
      setError(errorMessage(failure) ?? t`The row was not split.`);
      return;
    }
    onClose();
  }

  const title = rowTitle(row, catalog);
  return (
    <Modal title={t`Split «${title}»`} isOpen onOpenChange={(open) => !open && onClose()}>
      <p className="m-0 max-w-prose">
        {t`The parts go into a new row of the same order, last in the queue you choose. This row keeps what it has made.`}
      </p>
      <NumberField
        label={t`How many to take out`}
        value={count}
        minValue={1}
        maxValue={Math.max(1, most)}
        onChange={setCount}
        incrementLabel={t`One more`}
        decrementLabel={t`One less`}
        description={t`Up to ${most} of the ${left} still to make.`}
      />
      <Select
        label={t`Into the queue`}
        value={queueId}
        onChange={setQueueId}
        options={siblings.map((one) => ({ id: one.id, label: queueName(one) }))}
      />
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-col-reverse gap-2 border-rule border-t pt-4 desk:flex-row desk:justify-end">
        <Button onPress={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          variant="brass"
          isPending={pending}
          isDisabled={most < 1}
          onPress={() => void save()}
        >
          <Trans>Split</Trans>
        </Button>
      </div>
    </Modal>
  );
}
