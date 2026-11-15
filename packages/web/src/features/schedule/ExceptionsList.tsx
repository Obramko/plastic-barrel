import { Add, Edit, Hourglass, TrashCan, UserFollow } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Form } from 'react-aria-components';
import { errorMessage, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { readClockTime } from '../../app/clockTime.ts';
import { EXCEPTIONS_KEY, exceptionsQuery, type ScheduleException } from '../../app/locations.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { ChoiceCards } from '../../ui/ChoiceCards.tsx';
import { ClockTimeField } from '../../ui/ClockTimeField.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { TextField } from '../../ui/TextField.tsx';

/** Whose exceptions: yours, another person's, or a location’s staffed hours. */
export type ExceptionOwner =
  | { kind: 'me'; userId: string }
  | { kind: 'user'; userId: string; username: string }
  | { kind: 'hours' };

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The local date `at` falls on in `zone`, "YYYY-MM-DD". */
export function localDay(at: Date, zone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
}

/** `day` moved by `days` calendar days. */
export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** "Sat 7 Nov": a local date in the interface language. */
export function useShortDate(): (day: string) => string {
  const { i18n } = useLingui();
  return (day) =>
    i18n.date(new Date(`${day}T12:00:00Z`), {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      timeZone: 'UTC',
    });
}

function ExceptionForm({
  locationId,
  owner,
  editing,
  today,
  onDone,
}: {
  locationId: string;
  owner: ExceptionOwner;
  editing: ScheduleException | null;
  today: string;
  onDone: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const hours = owner.kind === 'hours';
  const ownerName = owner.kind === 'user' ? owner.username : '';
  const [date, setDate] = useState(editing?.date ?? today);
  const [kind, setKind] = useState<'off' | 'present'>(editing?.kind ?? 'off');
  const [from, setFrom] = useState(editing?.from ?? '09:00');
  const [to, setTo] = useState(editing?.to ?? '12:00');
  const [avoid, setAvoid] = useState(editing?.avoidRunouts ?? false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(): Promise<void> {
    setPending(true);
    setError(null);
    try {
      const { data, error: refused } = await api.POST('/api/schedules/exceptions', {
        body: {
          locationId,
          ...(owner.kind === 'me' ? {} : { userId: owner.kind === 'hours' ? null : owner.userId }),
          date,
          kind,
          ...(kind === 'present'
            ? { from: readClockTime(from) ?? from, to: readClockTime(to) ?? to }
            : {}),
          ...(hours ? { avoidRunouts: avoid } : {}),
        },
      });
      if (data === undefined) {
        setError(errorMessage(refused) ?? t`The server did not take the exception.`);
        return;
      }
      // The old date goes only once the new one is stored, so a refusal loses nothing.
      if (editing !== null && editing.date !== date) {
        await api.DELETE('/api/schedules/exceptions/{id}', {
          params: { path: { id: editing.id } },
        });
      }
      await queryClient.invalidateQueries({ queryKey: EXCEPTIONS_KEY });
      onDone();
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  return (
    <Form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <TextField
        label={t`Date`}
        type="date"
        isRequired
        autoFocus
        value={date}
        onChange={setDate}
        validate={(value) => (DAY.test(value) ? null : t`Pick the date.`)}
      />
      <ChoiceCards
        label={t`That day`}
        value={kind}
        onChange={setKind}
        options={[
          {
            id: 'off',
            label: hours ? t`Nobody here` : owner.kind === 'user' ? t`Not here` : t`I am not here`,
            description: hours
              ? t`The staffed hours do not count that day.`
              : owner.kind === 'user'
                ? t`${ownerName}’s week does not count that day.`
                : t`Your week does not count that day.`,
          },
          { id: 'present', label: t`Extra hours` },
        ]}
      />
      {kind === 'present' && (
        <div className="grid grid-cols-2 gap-4">
          <ClockTimeField label={t`From`} isRequired value={from} onChange={setFrom} />
          <ClockTimeField label={t`To`} isRequired value={to} onChange={setTo} />
        </div>
      )}
      {hours && (
        <div className="flex flex-col">
          <Checkbox isSelected={avoid} onChange={setAvoid} aria-describedby="avoid-runouts-help">
            <Trans>Avoid runouts this day</Trans>
          </Checkbox>
          <p id="avoid-runouts-help" className="m-0 pl-7 text-meta text-muted">
            <Trans>The scheduler treats a runout with nobody there as a last resort.</Trans>
          </p>
        </div>
      )}
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="quiet" onPress={onDone}>
          <Trans>Cancel</Trans>
        </Button>
        <Button type="submit" variant="brass" isPending={pending}>
          <Trans>Save</Trans>
        </Button>
      </div>
    </Form>
  );
}

export interface ExceptionsListProps {
  locationId: string;
  zone: string;
  owner: ExceptionOwner;
}

/**
 * The date exceptions ahead (scheduler spec 4.1a): a day off or extra hours, and on the staffed
 * hours whether prints should avoid running out that day. Each change is saved at once.
 */
export function ExceptionsList({ locationId, zone, owner }: ExceptionsListProps) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const shortDate = useShortDate();
  const today = localDay(useNow(60 * 60 * 1000), zone);
  const rows = useQuery(exceptionsQuery(api, locationId, today, addDays(today, 365)));
  const [dialog, setDialog] = useState<{ editing: ScheduleException | null } | null>(null);
  const hours = owner.kind === 'hours';
  const ownerName = owner.kind === 'user' ? owner.username : '';
  const own = (rows.data ?? []).filter((row) =>
    owner.kind === 'hours' ? row.userId === null : row.userId === owner.userId,
  );

  async function remove(row: ScheduleException) {
    await api.DELETE('/api/schedules/exceptions/{id}', { params: { path: { id: row.id } } });
    await queryClient.invalidateQueries({ queryKey: EXCEPTIONS_KEY });
  }

  return (
    <section aria-labelledby={`exceptions-${locationId}`} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={`exceptions-${locationId}`} className="m-0 font-semibold text-label">
          <Trans>Exceptions</Trans>
        </h3>
        <Button onPress={() => setDialog({ editing: null })}>
          <Add size={16} aria-hidden="true" />
          <Trans>Add exception</Trans>
        </Button>
      </div>
      {owner.kind === 'me' && (
        <p className="m-0 text-muted">
          <Trans>One-off days that differ from your week: a day off, or extra hours.</Trans>
        </p>
      )}
      {owner.kind === 'user' && (
        <p className="m-0 text-muted">
          <Trans>
            One-off days that differ from {ownerName}’s week: a day off, or extra hours.
          </Trans>
        </p>
      )}
      {own.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>No exceptions ahead.</Trans>
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {own.map((row) => {
            const day = shortDate(row.date);
            const from = row.from ?? '';
            const to = row.to ?? '';
            const setter = row.setBy?.username ?? '';
            return (
              <li
                key={row.id}
                className="grid grid-cols-[6.5rem_minmax(0,1fr)_auto] items-center gap-3 border-rule border-t py-2.5"
              >
                <span>{day}</span>
                <span className="flex flex-col">
                  <span className="font-medium">
                    {row.kind === 'off' ? (
                      hours ? (
                        <Trans>Nobody here</Trans>
                      ) : owner.kind === 'user' ? (
                        <Trans>Not here</Trans>
                      ) : (
                        <Trans>I am not here</Trans>
                      )
                    ) : (
                      <Trans>
                        Extra hours {from}–{to}
                      </Trans>
                    )}
                  </span>
                  {row.setBy != null && row.setBy.userId !== row.userId && (
                    <span className="inline-flex items-center gap-1 text-meta text-muted">
                      <UserFollow size={14} aria-hidden="true" />
                      <Trans>set by {setter}</Trans>
                    </span>
                  )}
                  {hours && row.avoidRunouts && (
                    <span className="inline-flex items-center gap-1 text-meta text-brass">
                      <Hourglass size={12} aria-hidden="true" />
                      <Trans>Prints avoid running out this day</Trans>
                    </span>
                  )}
                </span>
                <span className="flex">
                  <Button
                    variant="quiet"
                    size="icon"
                    aria-label={t`Change the exception on ${day}`}
                    onPress={() => setDialog({ editing: row })}
                  >
                    <Edit size={16} aria-hidden="true" />
                  </Button>
                  <Button
                    variant="quietDanger"
                    size="icon"
                    aria-label={t`Remove the exception on ${day}`}
                    onPress={() => void remove(row)}
                  >
                    <TrashCan size={16} aria-hidden="true" />
                  </Button>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <Modal
        title={dialog?.editing ? t`Change exception` : t`Add exception`}
        isOpen={dialog !== null}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
      >
        {dialog !== null && (
          <ExceptionForm
            locationId={locationId}
            owner={owner}
            editing={dialog.editing}
            today={today}
            onDone={() => setDialog(null)}
          />
        )}
      </Modal>
    </section>
  );
}
