import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import { useDates } from '../../app/dates.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ChoiceCards } from '../../ui/ChoiceCards.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { type SchedulerEntry, useSchedulers, useSetQueueScheduler } from '../scheduler/queries.ts';
import type { Queue } from './queries.ts';
import { useQueueName } from './queueText.ts';

/**
 * Which scheduler picks a queue's plates (rethink spec 11.6b): the simple player or an outside
 * scheduler that registered with the farm. The farm walks the queues; the scheduler picks the row
 * and the plate inside the queue it reached.
 */
export function QueueSchedulerDialog({ queue, onClose }: { queue: Queue; onClose: () => void }) {
  const { t } = useLingui();
  const dates = useDates();
  const queueName = useQueueName();
  const schedulers = useSchedulers().data ?? [];
  const setScheduler = useSetQueueScheduler();
  const [chosen, setChosen] = useState(queue.schedulerId);
  const [error, setError] = useState<string | null>(null);
  const describe = (scheduler: SchedulerEntry): string => {
    if (scheduler.builtIn)
      return t`Runs in the farm. Follows the groups, the row order and the visits.`;
    if (scheduler.waitingSince !== null) {
      const since = dates.time(new Date(scheduler.waitingSince));
      return t`Runs outside the farm. Has not answered since ${since}.`;
    }
    if (scheduler.lastSeenAt === null) return t`Runs outside the farm. Not seen yet.`;
    const seen = dates.time(new Date(scheduler.lastSeenAt));
    return t`Runs outside the farm. Last seen at ${seen}.`;
  };
  async function save(): Promise<void> {
    setError(null);
    try {
      await setScheduler.mutateAsync({ queueId: queue.id, schedulerId: chosen });
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t`The scheduler was not changed.`);
    }
  }
  return (
    <Modal
      title={t`Scheduler of ${queueName(queue)}`}
      isOpen
      onOpenChange={(open) => !open && onClose()}
    >
      <ChoiceCards
        label={t`Who picks the plates`}
        value={chosen}
        onChange={setChosen}
        options={schedulers.map((scheduler) => ({
          id: scheduler.id,
          label: scheduler.builtIn ? t`Simple player` : scheduler.name,
          description: describe(scheduler),
        }))}
      />
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-col-reverse gap-2 border-rule border-t pt-4 desk:flex-row desk:justify-end">
        <Button onPress={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          variant="brass"
          isPending={setScheduler.isPending}
          isDisabled={chosen === queue.schedulerId}
          onPress={() => void save()}
        >
          <Trans>Save</Trans>
        </Button>
      </div>
    </Modal>
  );
}
