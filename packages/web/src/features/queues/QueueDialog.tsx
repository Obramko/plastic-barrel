import { Trans, useLingui } from '@lingui/react/macro';
import { nextQueueColour } from '@plastic-barrel/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { useClock } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { ChoiceCards } from '../../ui/ChoiceCards.tsx';
import { ClockTimeField } from '../../ui/ClockTimeField.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { colours, useCalendar } from '../calendar/data.ts';
import { clockTime } from './PauseDialog.tsx';
import { QueueColourField } from './QueueColourField.tsx';
import {
  locationQueuesQuery,
  printerQueuesQuery,
  QUEUES_KEY,
  type Queue,
  type QueueEnds,
} from './queries.ts';
import { useQueueName } from './queueText.ts';
import { NO_SHIFT, type Shift, ShiftField, type ShiftPerson, sameShift } from './ShiftField.tsx';

/**
 * A queue's name, colour and conditions (scheduler rethink spec 6, owner 24 November): when the print ends
 * is one of three cards, so a queue cannot ask for both ends at once; the spool is a tick of its own.
 * Adds a queue when `queue` is null.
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
  const [ends, setEnds] = useState<QueueEnds>(queue?.ends ?? 'any');
  const [spoolLasts, setSpoolLasts] = useState(queue?.spoolLasts ?? false);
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
  const [days, setDays] = useState<number[]>(queue?.days ?? []);
  const wall = (at: string | null | undefined) =>
    at == null
      ? { day: '', time: '' }
      : { day: dates.day(new Date(at)), time: dates.time(new Date(at)) };
  const [from, setFrom] = useState(wall(queue?.from));
  const [to, setTo] = useState(wall(queue?.to));
  const [shift, setShift] = useState<Shift>(queue?.shift ?? NO_SHIFT);
  const today = dates.day(useClock().now());
  const calendar = useCalendar(today, today);
  const known = calendar.data === undefined ? undefined : colours(calendar.data);
  const people: ShiftPerson[] | undefined = calendar.data?.operators.map((one) => ({
    userId: one.userId,
    name: one.username,
    colour: known?.get(one.userId)?.colour ?? 'var(--color-rule)',
  }));
  // Sent only when it changed, so a person who cannot see the people never clears them.
  const shiftChange = sameShift(shift, queue?.shift ?? NO_SHIFT) ? {} : { shift };
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A day without a time: from its start, or to its end.
  const moment = (part: { day: string; time: string }, end: boolean): string | null => {
    if (part.day === '') return null;
    const time = clockTime(part.time);
    if (time !== null) return dates.instant(part.day, time).toISOString();
    const next = end ? new Date(dates.instant(part.day, '00:00').getTime() + 86_400_000) : null;
    return (next ?? dates.instant(part.day, '00:00')).toISOString();
  };
  const limits = { days, from: moment(from, false), to: moment(to, true) };
  const badWindow = limits.from !== null && limits.to !== null && limits.from >= limits.to;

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
      if (queue === null) {
        const made = await api.POST('/api/queues', {
          body: {
            owner,
            name: trimmed,
            ends,
            spoolLasts,
            ...(colour === undefined ? {} : { colour }),
          },
        });
        failure = made.error;
        if (made.data !== undefined) {
          failure = (
            await api.PATCH('/api/queues/{id}', {
              params: { path: { id: made.data.id } },
              body: { ...limits, ...shiftChange },
            })
          ).error;
        }
      } else {
        failure = (
          await api.PATCH('/api/queues/{id}', {
            params: { path: { id: queue.id } },
            body: {
              name: named,
              ends,
              spoolLasts,
              ...limits,
              ...(colour === undefined ? {} : { colour }),
              ...shiftChange,
            },
          })
        ).error;
      }
      if (failure !== undefined) {
        setError(errorMessage(failure as never) ?? t`The queue did not change.`);
        return;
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
    >
      <TextField label={t`Name`} labelSize="small" value={name} onChange={setName} isRequired />
      {colour !== undefined && <QueueColourField value={colour} onChange={setChosen} />}
      <ChoiceCards
        label={t`When the print ends`}
        value={ends}
        onChange={setEnds}
        options={[
          { id: 'any', label: t`Any time`, description: t`No condition on the end.` },
          {
            id: 'here',
            label: t`While someone is here`,
            description: t`A plate passes when it ends before today’s presence ends, so someone clears it.`,
          },
          {
            id: 'away',
            label: t`Without people`,
            description: t`A plate passes when it ends after today’s presence, at night or on a day off.`,
          },
        ]}
      />
      <div className="flex flex-col">
        <Checkbox isSelected={spoolLasts} onChange={setSpoolLasts}>
          <Trans>Spool lasts until people come</Trans>
        </Checkbox>
        <span className="pl-7 text-meta text-muted">
          <Trans>
            A plate passes when no spool runs out while nobody is there. A spool of unknown weight
            passes.
          </Trans>
        </span>
      </div>
      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend className="mb-2 p-0 font-semibold">
          <Trans>Days of the week</Trans>
        </legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {[1, 2, 3, 4, 5, 6, 7].map((day) => (
            <Checkbox
              key={day}
              isSelected={days.includes(day)}
              onChange={(on) =>
                setDays((now) => (on ? [...now, day].sort() : now.filter((one) => one !== day)))
              }
            >
              {dates.calendarDay(`2026-11-${String(22 + day).padStart(2, '0')}`, {
                weekday: 'short',
              })}
            </Checkbox>
          ))}
        </div>
        <span className="text-meta text-muted">
          <Trans>A print passes when every day it runs on is ticked. None ticked: any day.</Trans>
        </span>
      </fieldset>
      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend className="mb-2 p-0 font-semibold">
          <Trans>Window</Trans>
        </legend>
        <div className="grid gap-4 desk:grid-cols-2">
          <TextField
            label={t`From, day`}
            type="date"
            value={from.day}
            onChange={(day) => setFrom((now) => ({ ...now, day }))}
          />
          <ClockTimeField
            label={t`From, time`}
            value={from.time}
            onChange={(time) => setFrom((now) => ({ ...now, time }))}
            description={t`Empty: from the start of the day.`}
          />
          <TextField
            label={t`To, day`}
            type="date"
            value={to.day}
            onChange={(day) => setTo((now) => ({ ...now, day }))}
          />
          <ClockTimeField
            label={t`To, time`}
            value={to.time}
            onChange={(time) => setTo((now) => ({ ...now, time }))}
            description={t`Empty: to the end of the day.`}
          />
        </div>
        <span className="text-meta text-muted">
          <Trans>
            A print passes when it starts and ends inside the window. Leave a side empty for no
            limit.
          </Trans>
        </span>
      </fieldset>
      {people !== undefined && <ShiftField value={shift} onChange={setShift} people={people} />}
      {badWindow && <Alert tone="error">{t`The window has to end after it starts.`}</Alert>}
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-col-reverse gap-2 border-rule border-t pt-4 desk:flex-row desk:justify-end">
        <Button onPress={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          variant="brass"
          isPending={pending}
          isDisabled={name.trim() === '' || badWindow}
          onPress={() => void save()}
        >
          {queue === null ? <Trans>Add the queue</Trans> : <Trans>Save</Trans>}
        </Button>
      </div>
    </Modal>
  );
}
