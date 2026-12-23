import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { QUEUES_KEY } from '../production/queries.ts';
import { useQueueName } from '../queues/queueText.ts';
import { Swatch } from './DayList.tsx';
import { byName, type TeamWithQueues } from './teams.ts';

/** Someone a team can have: an account that can be at the farm, with their calendar colour. */
export interface TeamPerson {
  userId: string;
  name: string;
  colour: string;
}

/** A team's name and people, and its deletion (teams spec). Makes a team when `team` is null. */
export function TeamDialog({
  team,
  people,
  onClose,
}: {
  team: TeamWithQueues | null;
  people: TeamPerson[];
  onClose: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const queueName = useQueueName();
  const [name, setName] = useState(team?.name ?? '');
  const [userIds, setUserIds] = useState<string[]>(team?.userIds ?? []);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const nameOf = (userId: string) =>
    people.find((one) => one.userId === userId)?.name ?? t`no account`;
  const named = (team?.queues ?? []).map((queue) => ({ queue, name: queueName(queue) }));
  // Every location has a Night: a name that repeats says whose queue it is.
  const queues = named
    .map((one) =>
      named.filter((other) => other.name === one.name).length > 1
        ? `${one.name} (${one.queue.ownerName})`
        : one.name,
    )
    .join(', ');
  const members = byName(team?.userIds ?? [], people)
    .map(nameOf)
    .join(', ');
  const gone = (team?.userIds ?? []).filter((id) => !people.some((one) => one.userId === id));

  async function save() {
    setPending(true);
    setError(null);
    try {
      const body = { name: name.trim(), userIds };
      const { data, error: refused } =
        team === null
          ? await api.POST('/api/teams', { body })
          : await api.PATCH('/api/teams/{id}', { params: { path: { id: team.id } }, body });
      if (data === undefined) {
        setError(errorMessage(refused) ?? t`The team was not saved.`);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: QUEUES_KEY });
      onClose();
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  const tick = (userId: string, on: boolean) =>
    setUserIds(on ? [...userIds, userId] : userIds.filter((id) => id !== userId));

  return (
    <Modal
      title={team === null ? t`New team` : t`Team ${team.name}`}
      isOpen
      onOpenChange={(open) => !open && onClose()}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <TextField
          label={t`Name`}
          labelSize="small"
          value={name}
          onChange={setName}
          maxLength={60}
          isRequired
        />
        <fieldset className="m-0 flex flex-col border-0 p-0">
          <legend className="mb-1.5 p-0 font-medium text-label">
            <Trans>People</Trans>
          </legend>
          {people.map((person) => (
            <Checkbox
              key={person.userId}
              isSelected={userIds.includes(person.userId)}
              onChange={(on) => tick(person.userId, on)}
            >
              <Swatch colour={person.colour} />
              <span className="min-w-0 break-words">{person.name}</span>
            </Checkbox>
          ))}
          {gone.map((userId) => (
            <Checkbox
              key={userId}
              isSelected={userIds.includes(userId)}
              onChange={(on) => tick(userId, on)}
            >
              <span className="text-muted">
                <Trans>no account</Trans>
              </span>
            </Checkbox>
          ))}
          {userIds.length === 0 && (
            <span className="text-meta text-muted">
              <Trans>Choose at least one person.</Trans>
            </span>
          )}
        </fieldset>
        {queues !== '' && (
          <Alert tone="info">
            <Trans>Queues that name this team: {queues}. They follow the change at once.</Trans>
          </Alert>
        )}
        {error !== null && <Alert tone="error">{error}</Alert>}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {team !== null && (
            <Button variant="quietDanger" onPress={() => setDeleting(true)} className="mr-auto">
              <Trans>Delete the team</Trans>
            </Button>
          )}
          <Button variant="quiet" onPress={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button
            type="submit"
            variant="brass"
            isPending={pending}
            isDisabled={name.trim() === '' || userIds.length === 0}
          >
            {team === null ? <Trans>Add the team</Trans> : <Trans>Save</Trans>}
          </Button>
        </div>
      </form>
      {team !== null && (
        <ConfirmDialog
          title={t`Delete the team “${team.name}”?`}
          isOpen={deleting}
          onClose={() => setDeleting(false)}
          confirmLabel={t`Delete the team`}
          onConfirm={async () => {
            const { error: refused, response } = await api.DELETE('/api/teams/{id}', {
              params: { path: { id: team.id } },
            });
            if (response.status !== 204) {
              return errorMessage(refused) ?? t`The team was not deleted.`;
            }
            await queryClient.invalidateQueries({ queryKey: QUEUES_KEY });
            onClose();
            return null;
          }}
        >
          {queues === '' ? (
            <Trans>No queue names it.</Trans>
          ) : (
            <Trans>
              Queues that name it: {queues}. Its people take its place in their conditions:{' '}
              {members}. The queues work as they do now.
            </Trans>
          )}
        </ConfirmDialog>
      )}
    </Modal>
  );
}
