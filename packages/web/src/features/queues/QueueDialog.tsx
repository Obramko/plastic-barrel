import { Trans, useLingui } from '@lingui/react/macro';
import { type GroupPick, nextQueueColour } from '@plastic-barrel/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { useClock } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { locationSettingsQuery } from '../../app/locations.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { colours, useCalendar } from '../calendar/data.ts';
import { teamsQuery } from '../calendar/teams.ts';
import { GroupPickField } from '../settings/GroupPickField.tsx';
import { type ConditionPerson, ConditionsField } from './ConditionTree.tsx';
import { badWindow, type EditGroup, firstEmpty, keyed, plain } from './conditionTree.ts';
import { QueueColourField } from './QueueColourField.tsx';
import {
  locationQueuesQuery,
  printerQueuesQuery,
  QUEUES_KEY,
  type Queue,
  queueSettingsQuery,
} from './queries.ts';
import { useQueueName } from './queueText.ts';

/**
 * A queue's name, colour and conditions (queue condition groups spec): the conditions are a tree of
 * AND, OR and NOT, sent whole. A new queue starts with an empty root AND. Adds a queue when `queue`
 * is null. What the queue takes from a group first is a setting of its own (order dates spec), sent
 * after the queue and only when it changed.
 */
export function QueueDialog({
  isOpen,
  onClose,
  queue,
  owner,
}: {
  isOpen: boolean;
  onClose: () => void;
  queue: Queue | null;
  owner: Queue['owner'];
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const queueName = useQueueName();
  const [name, setName] = useState(queue === null ? '' : queueName(queue));
  const [chosen, setChosen] = useState<string | undefined>(queue?.colour);
  // A new queue starts with a colour its neighbours lack, as the server would pick.
  const located = owner.kind === 'location' && queue === null;
  const locationQueues = useQuery({ ...locationQueuesQuery(api, owner.id), enabled: located });
  const printerQueues = useQuery({
    ...printerQueuesQuery(api, owner.id),
    enabled: owner.kind === 'printer' && queue === null,
  });
  const neighbours = located ? locationQueues.data : printerQueues.data?.own;
  const colour =
    chosen ??
    (neighbours === undefined
      ? undefined
      : nextQueueColour(neighbours.map((other) => other.colour)));
  const dates = useDates();
  const [conditions, setConditions] = useState<EditGroup>(() =>
    keyed(queue?.conditions ?? { type: 'group', op: 'and', not: false, children: [] }),
  );
  const today = dates.day(useClock().now());
  const calendar = useCalendar(today, today);
  const known = calendar.data === undefined ? undefined : colours(calendar.data);
  const people: ConditionPerson[] | undefined = calendar.data?.operators.map((one) => ({
    userId: one.userId,
    name: one.username,
    colour: known?.get(one.userId)?.colour ?? 'var(--color-rule)',
  }));
  const teams = useQuery(teamsQuery(api));
  const empty = firstEmpty(conditions) !== null;
  const wrongWindow = badWindow(conditions);
  // What the queue takes from a group first. A queue not stored yet has only its location to follow.
  const stored = useQuery({
    ...queueSettingsQuery(api, queue?.id ?? 'new'),
    enabled: queue !== null && queue.schedulerId === 'player',
  }).data?.groupPick;
  const locationId = located ? owner.id : printerQueues.data?.location[0]?.owner.id;
  const above = useQuery({
    ...locationSettingsQuery(api, locationId ?? 'unknown'),
    enabled: queue === null && locationId !== undefined,
  }).data?.groupPick;
  const levels = queue === null ? above : stored;
  const ownPick = stored?.queue ?? null;
  const [picked, setPicked] = useState<GroupPick | null | undefined>(undefined);
  const pick = picked === undefined ? ownPick : picked;
  // A new queue that is stored while its setting is not: saving again changes that queue.
  const [added, setAdded] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    setPending(true);
    setError(null);
    try {
      const trimmed = name.trim();
      // A preset queue keeps its own name in every language while the name stays as shown.
      const named =
        queue !== null && queue.preset !== null && trimmed === queueName({ ...queue, name: null })
          ? null
          : trimmed;
      let failure: unknown;
      let id = queue?.id ?? added;
      if (id === null) {
        const made = await api.POST('/api/queues', {
          body: {
            owner,
            name: trimmed,
            conditions: plain(conditions),
            ...(colour === undefined ? {} : { colour }),
          },
        });
        failure = made.error;
        id = made.data?.id ?? null;
        setAdded(id);
        // The queue is a neighbour of itself from here on, so the suggestion would move on.
        setChosen(colour);
      } else {
        failure = (
          await api.PATCH('/api/queues/{id}', {
            params: { path: { id } },
            body: {
              name: named,
              conditions: plain(conditions),
              ...(colour === undefined ? {} : { colour }),
            },
          })
        ).error;
      }
      if (failure !== undefined) {
        setError(errorMessage(failure as never) ?? t`The queue did not change.`);
        return;
      }
      if (id !== null && pick !== ownPick) {
        const { error: refused } = await api.PUT('/api/settings/queue/{id}', {
          params: { path: { id } },
          body: { groupPick: pick },
        });
        if (refused !== undefined) {
          await queryClient.invalidateQueries({ queryKey: QUEUES_KEY });
          const why = errorMessage(refused as never) ?? t`Try again in a moment.`;
          setError(
            queue === null
              ? t`The queue is added, but what it takes first was not saved. ${why}`
              : t`The queue is saved, but what it takes first was not. ${why}`,
          );
          return;
        }
      }
      await queryClient.invalidateQueries({ queryKey: QUEUES_KEY });
      onClose();
    } finally {
      setPending(false);
    }
  }

  return (
    <Modal
      title={queue === null ? t`New queue` : t`Queue ${queueName(queue)}`}
      isOpen={isOpen}
      onOpenChange={(open) => !open && onClose()}
      wide
    >
      <TextField label={t`Name`} labelSize="small" value={name} onChange={setName} isRequired />
      {colour !== undefined && <QueueColourField value={colour} onChange={setChosen} />}
      {levels !== undefined && (
        <GroupPickField
          editing="queue"
          value={pick}
          inherited={
            levels.location === null
              ? { value: levels.farm, from: 'farm' }
              : { value: levels.location, from: 'location' }
          }
          onChange={setPicked}
        />
      )}
      <ConditionsField
        value={conditions}
        onChange={setConditions}
        people={people}
        teams={teams.data ?? queue?.teams}
      />
      {wrongWindow && <Alert tone="error">{t`The window has to end after it starts.`}</Alert>}
      {empty && (
        <Alert tone="warning">{t`A condition has no value yet: fill it in or remove it.`}</Alert>
      )}
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-col-reverse gap-2 border-rule border-t pt-4 desk:flex-row desk:justify-end">
        <Button onPress={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          variant="brass"
          isPending={pending}
          isDisabled={name.trim() === '' || wrongWindow || empty}
          onPress={() => void save()}
        >
          {queue === null && added === null ? <Trans>Add the queue</Trans> : <Trans>Save</Trans>}
        </Button>
      </div>
    </Modal>
  );
}
