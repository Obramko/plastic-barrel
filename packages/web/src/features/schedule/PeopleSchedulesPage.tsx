import { ArrowLeft, ArrowRight, Edit, Moon, User, View, ViewOff } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ToggleButton } from 'react-aria-components';
import { errorMessage, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { zonedInstant } from '../../app/dates.ts';
import { locationsQuery, type WeeklyBreak, type WeeklyStretch } from '../../app/locations.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { can, useMe } from '../../app/session.ts';
import { useSettings } from '../../app/settings.ts';
import { VISIT_FORECAST_KEY } from '../../app/visits.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { Section } from '../../ui/Section.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { Select } from '../../ui/Select.tsx';
import { PermissionRefusal } from '../access/RequireView.tsx';
import { BreaksEditor } from './BreaksEditor.tsx';
import { addDays, localDay } from './ExceptionsList.tsx';
import { PersonPresence } from './PersonPresence.tsx';
import { ISO_DAYS, useWeekSummary, WeeklyEditor } from './WeeklyEditor.tsx';
import { HourScale, Lane, TrackDay, type TrackPiece } from './WeekTracks.tsx';

type Week = paths['/api/schedules/week']['get']['responses'][200]['content']['application/json'];
type Person = Week['people'][number];

const COLOURS = [
  'var(--color-series-1)',
  'var(--color-series-2)',
  'var(--color-series-4)',
  'var(--color-series-3)',
  'var(--color-series-5)',
  'var(--color-series-6)',
];
const HOURS = 'hours';

/** The Monday of the week `day` falls in. */
function mondayOf(day: string): string {
  const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
  return addDays(day, -((weekday + 6) % 7));
}

/** The pieces of `stretches` that fall on the local day starting at `start`, in minutes. */
function piecesOn(
  stretches: { from: string; to: string }[],
  start: Date,
  end: Date,
  colour: string | undefined,
  tone: TrackPiece['tone'],
): TrackPiece[] {
  const span = end.getTime() - start.getTime();
  return stretches.flatMap((stretch) => {
    const from = Math.max(Date.parse(stretch.from), start.getTime());
    const to = Math.min(Date.parse(stretch.to), end.getTime());
    if (to <= from) return [];
    const scale = (at: number) => ((at - start.getTime()) / span) * 24 * 60;
    return [
      { from: scale(from), to: scale(to), tone, ...(colour === undefined ? {} : { colour }) },
    ];
  });
}

function PersonDialog({
  person,
  locationId,
  onClose,
}: {
  person: Person | null;
  locationId: string;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<WeeklyStretch[] | null>(null);
  const [breaksDraft, setBreaks] = useState<WeeklyBreak[] | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = person?.username ?? '';
  const weekly = draft ?? person?.weekly ?? [];
  const breaks = breaksDraft ?? person?.breaks ?? [];

  async function save() {
    if (person === null) return;
    setPending(true);
    try {
      const { data, error: refused } = await api.PUT('/api/schedules/users/{userId}/{locationId}', {
        params: { path: { userId: person.userId, locationId } },
        body: { weekly, breaks },
      });
      if (data === undefined) {
        setError(errorMessage(refused) ?? t`The server did not take the week.`);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: ['schedules', 'week'] });
      void queryClient.invalidateQueries({ queryKey: VISIT_FORECAST_KEY });
      setDraft(null);
      setBreaks(null);
      onClose();
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  return (
    <Modal
      title={t`${name}’s week`}
      wide
      isOpen={person !== null}
      onOpenChange={(open) => {
        if (!open) {
          setDraft(null);
          setBreaks(null);
          onClose();
        }
      }}
    >
      <div className="flex flex-col gap-4">
        <WeeklyEditor label={t`${name}’s week`} flexibleEnd value={weekly} onChange={setDraft} />
        <BreaksEditor
          label={t`${name}’s week`}
          value={breaks}
          onChange={setBreaks}
          weekly={weekly}
        />
        {error !== null && <Alert tone="error">{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button
            variant="quiet"
            onPress={() => {
              setDraft(null);
              setBreaks(null);
              onClose();
            }}
          >
            <Trans>Cancel</Trans>
          </Button>
          <Button variant="brass" isPending={pending} onPress={() => void save()}>
            <Trans>Save</Trans>
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function NobodyDialog({
  isOpen,
  locationId,
  zone,
  today,
  onClose,
}: {
  isOpen: boolean;
  locationId: string;
  zone: string;
  today: string;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setPending(true);
    const day = addDays(today, 1);
    try {
      const { data, error: refused } = await api.POST('/api/presence/changes', {
        body: {
          kind: 'not_coming',
          locationId,
          nobody: true,
          from: zonedInstant(day, '00:00', zone).toISOString(),
          to: zonedInstant(addDays(day, 1), '00:00', zone).toISOString(),
        },
      });
      if (data === undefined) {
        setError(errorMessage(refused) ?? t`The server did not take the change.`);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: ['schedules', 'week'] });
      void queryClient.invalidateQueries({ queryKey: VISIT_FORECAST_KEY });
      onClose();
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  return (
    <Modal title={t`Nobody tomorrow`} isOpen={isOpen} onOpenChange={(open) => !open && onClose()}>
      <div className="flex flex-col gap-4">
        <p className="m-0">
          <Trans>
            Everyone who works here is marked not coming, and so are the staffed hours. The
            scheduler then plans for a farm nobody visits that day.
          </Trans>
        </p>
        {error !== null && <Alert tone="error">{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="quiet" onPress={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button variant="danger" isPending={pending} onPress={() => void confirm()}>
            <Trans>Nobody tomorrow</Trans>
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * Everyone's schedules at a location, a week at a time (plan Task 2.6): one day per row with a thin
 * lane per person and one for the staffed hours, exceptions marked on the day, and the people list
 * with a way to change each one's week. Seeing it needs `presence.view` (spec 6.2c); changing a week
 * and "nobody tomorrow" need `presence.manage`.
 */
export function PeopleSchedulesPage() {
  const { i18n, t } = useLingui();
  const api = useApi();
  const me = useMe().data;
  const allowed = me != null && can(me, 'presence.view');
  const manage = me != null && can(me, 'presence.manage');
  const report = me != null && can(me, 'presence.report');
  const [picked, setPicked] = useState('');
  const now = useNow(60_000);
  const farmZone = useSettings().data?.farm.timeZone ?? 'UTC';
  const locations = useQuery({ ...locationsQuery(api), enabled: allowed }).data ?? [];
  const [chosen, setChosen] = useState<string | null>(null);
  const location =
    locations.find((entry) => entry.id === chosen) ??
    locations.find((entry) => entry.isDefault) ??
    locations[0];
  const zone = location?.timeZone ?? farmZone;
  const hhmm = (at: string) =>
    new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(new Date(at));
  const today = localDay(now, zone);
  const [from, setFrom] = useState<string | null>(null);
  const monday = from ?? mondayOf(today);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [editing, setEditing] = useState<Person | null>(null);
  const [nobody, setNobody] = useState(false);
  const summary = useWeekSummary();
  const week = useQuery({
    queryKey: ['schedules', 'week', location?.id ?? '', monday],
    enabled: allowed && location !== undefined,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/schedules/week', {
        params: { query: { locationId: location?.id ?? '', from: monday } },
      });
      if (data === undefined) throw new Error(`GET /api/schedules/week ${response.status}`);
      return data;
    },
  });

  if (!allowed) return <PermissionRefusal title={t`Schedules`} permission="presence.view" />;

  const days = ISO_DAYS.map((_, index) => addDays(monday, index));
  const dayLabel = (day: string) =>
    i18n.date(new Date(`${day}T12:00:00Z`), {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      timeZone: 'UTC',
    });
  const range = `${i18n.date(new Date(`${monday}T12:00:00Z`), { day: 'numeric', timeZone: 'UTC' })} – ${i18n.date(new Date(`${addDays(monday, 6)}T12:00:00Z`), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}`;
  const people = week.data?.people ?? [];
  const operators = week.data?.operators ?? [];
  const subject = operators.find((one) => one.userId === picked);
  const subjectWeek = people.find((person) => person.userId === picked);
  /** The chosen person as the week dialog takes them, with an empty week when they have none. */
  const asPerson = (one: { userId: string; username: string }): Person =>
    people.find((person) => person.userId === one.userId) ?? {
      ...one,
      weekly: [],
      breaks: [],
      upcomingExceptions: 0,
      changedBy: null,
      changedAt: null,
    };
  const colourOf = (userId: string) =>
    COLOURS[people.findIndex((person) => person.userId === userId) % COLOURS.length];
  const exceptionNote = (day: string) =>
    (week.data?.exceptions ?? [])
      .filter((row) => row.date === day)
      .map((row) => {
        const who =
          row.userId === null
            ? t`Staffed hours`
            : (people.find((person) => person.userId === row.userId)?.username ?? '…');
        return row.kind === 'off' ? t`${who} is not here` : t`${who} adds hours`;
      });

  return (
    <>
      <PageHeader
        title={t`Schedules`}
        actions={
          location !== undefined &&
          manage && (
            <Button variant="danger" onPress={() => setNobody(true)}>
              <Moon size={16} aria-hidden="true" />
              <Trans>Nobody tomorrow…</Trans>
            </Button>
          )
        }
      />
      <div className="flex max-w-[62rem] flex-col gap-5">
        {locations.length > 1 && location !== undefined && (
          <SegmentedControl
            label={t`Location`}
            layout="stacked"
            value={location.id}
            onChange={setChosen}
            options={locations.map((entry) => ({ id: entry.id, label: entry.name }))}
          />
        )}
        {(manage || report) && location !== undefined && (
          <Section title={<Trans>Someone’s presence</Trans>} divider={false}>
            <Select
              label={t`Person`}
              labelSize="small"
              layout="stacked"
              className="max-w-80"
              value={picked}
              onChange={setPicked}
              options={[
                { id: '', label: t`Choose a person` },
                ...operators.map(({ userId, username }) => ({
                  id: userId,
                  label: userId === me.id ? t`${username} (you)` : username,
                })),
              ]}
              description={
                report
                  ? t`Say for them what they would say themselves. It counts as theirs and shows who said it.`
                  : t`Change their week and their exceptions.`
              }
            />
            {subject !== undefined && (
              <PersonPresence
                key={`${location.id}-${subject.userId}`}
                locationId={location.id}
                zone={zone}
                person={subject}
                week={subjectWeek ?? null}
                report={report}
                manage={manage}
                onChangeWeek={() => setEditing(asPerson(subject))}
              />
            )}
          </Section>
        )}
        <div
          className={`flex flex-wrap items-end justify-between gap-4 ${manage || report ? 'border-rule border-t pt-6' : ''}`}
        >
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="quiet"
              size="icon"
              aria-label={t`The week before`}
              onPress={() => setFrom(addDays(monday, -7))}
            >
              <ArrowLeft size={16} aria-hidden="true" />
            </Button>
            <span className="min-w-32 text-center font-semibold">{range}</span>
            <Button
              variant="quiet"
              size="icon"
              aria-label={t`The week after`}
              onPress={() => setFrom(addDays(monday, 7))}
            >
              <ArrowRight size={16} aria-hidden="true" />
            </Button>
            <Button onPress={() => setFrom(null)}>
              <Trans>This week</Trans>
            </Button>
          </div>
        </div>
        <ul aria-label={t`Legend`} className="m-0 flex list-none flex-wrap gap-2 p-0">
          {[
            { id: HOURS, name: t`Staffed hours`, colour: 'var(--color-faint)' },
            ...people.map((person) => ({
              id: person.userId,
              name: person.username,
              colour: colourOf(person.userId) ?? '',
            })),
          ].map((entry) => (
            <li key={entry.id}>
              <ToggleButton
                isSelected={!hidden.has(entry.id)}
                onChange={(shown) => {
                  const next = new Set(hidden);
                  if (shown) next.delete(entry.id);
                  else next.add(entry.id);
                  setHidden(next);
                }}
                className="inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-full border border-rule bg-transparent px-3 text-meta text-text outline-brass-hi data-[selected=false]:text-faint data-[focus-visible]:outline-2"
              >
                {({ isSelected }) => (
                  <>
                    <span
                      aria-hidden="true"
                      className="h-2 w-3 rounded-sm"
                      style={{ backgroundColor: entry.colour }}
                    />
                    {entry.name}
                    {isSelected ? (
                      <View size={14} aria-hidden="true" />
                    ) : (
                      <ViewOff size={14} aria-hidden="true" />
                    )}
                  </>
                )}
              </ToggleButton>
            </li>
          ))}
        </ul>
        {week.data === undefined ? (
          <p role={week.isError ? 'alert' : 'status'} className="m-0 text-muted">
            {week.isError ? (
              <Trans>Could not load the week.</Trans>
            ) : (
              <Trans>Loading the week…</Trans>
            )}
          </p>
        ) : (
          <div className="flex flex-col gap-1">
            <ul className="m-0 flex list-none flex-col p-0">
              {days.map((day) => {
                const start = zonedInstant(day, '00:00', zone);
                const end = zonedInstant(addDays(day, 1), '00:00', zone);
                const notes = exceptionNote(day);
                const label = dayLabel(day);
                const staffed = (week.data?.presence ?? []).filter((p) => p.userId === null);
                const breaksOf = (userId: string | null) =>
                  piecesOn(
                    (week.data?.breaks ?? []).filter((p) => p.userId === userId),
                    start,
                    end,
                    undefined,
                    'break',
                  );
                return (
                  <li
                    key={day}
                    className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-start gap-3 border-rule border-t py-2"
                  >
                    <span className="flex flex-col">
                      <span>{label}</span>
                      {notes.map((note) => (
                        <span key={note} className="text-meta text-check">
                          {note}
                        </span>
                      ))}
                    </span>
                    <div className="flex flex-col gap-0.5">
                      {!hidden.has(HOURS) && (
                        <span className="px-1">
                          <Lane
                            thin
                            pieces={[
                              ...piecesOn(staffed, start, end, 'var(--color-faint)', 'lane'),
                              ...breaksOf(null),
                            ]}
                          />
                        </span>
                      )}
                      {people
                        .filter((person) => !hidden.has(person.userId))
                        .map((person) => {
                          const own = (week.data?.presence ?? []).filter(
                            (p) => p.userId === person.userId,
                          );
                          const pieces = piecesOn(own, start, end, colourOf(person.userId), 'lane');
                          const pauses = (week.data?.breaks ?? [])
                            .filter(
                              (p) =>
                                p.userId === person.userId &&
                                Date.parse(p.to) > start.getTime() &&
                                Date.parse(p.from) < end.getTime(),
                            )
                            .map((p) => `${hhmm(p.from)}–${hhmm(p.to)}`)
                            .join(', ');
                          const hours =
                            pieces.length === 0
                              ? t`not here`
                              : own
                                  .filter(
                                    (p) =>
                                      Date.parse(p.to) > start.getTime() &&
                                      Date.parse(p.from) < end.getTime(),
                                  )
                                  .map((p) => `${hhmm(p.from)}–${hhmm(p.to)}`)
                                  .join(', ');
                          const described = pauses === '' ? hours : t`${hours}, break ${pauses}`;
                          return (
                            <TrackDay
                              key={person.userId}
                              label={`${person.username}, ${label}`}
                              hours={described}
                              {...(manage ? { onOpen: () => setEditing(person) } : {})}
                              compact
                            >
                              <Lane thin pieces={[...pieces, ...breaksOf(person.userId)]} />
                            </TrackDay>
                          );
                        })}
                    </div>
                  </li>
                );
              })}
            </ul>
            <HourScale inset="ml-[7.25rem]" />
            <p className="m-0 mt-2 text-meta text-muted">
              {manage ? (
                <Trans>
                  Each thin line is one person. Point at a line to see the hours; click it to change
                  the week. Exceptions and announced changes are included.
                </Trans>
              ) : (
                <Trans>
                  Each thin line is one person. Point at a line to see the hours. Exceptions and
                  announced changes are included.
                </Trans>
              )}
            </p>
          </div>
        )}
        <Section title={<Trans>People</Trans>}>
          {people.length === 0 ? (
            <p className="m-0 text-muted">
              <Trans>Nobody works at this location yet.</Trans>
            </p>
          ) : (
            <ul className="m-0 flex list-none flex-col p-0">
              {people.map((person) => {
                const count = person.upcomingExceptions;
                const name = person.username;
                return (
                  <li
                    key={person.userId}
                    className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 border-rule border-t py-2.5 desk:grid-cols-[11rem_minmax(0,1fr)_8rem_auto]"
                  >
                    <span className="inline-flex items-center gap-2">
                      <User size={16} aria-hidden="true" className="text-muted" />
                      <span className="font-semibold">{name}</span>
                      {person.userId === me.id && (
                        <span className="text-meta text-muted">
                          <Trans>you</Trans>
                        </span>
                      )}
                    </span>
                    <span className="col-span-2 row-start-2 text-muted desk:col-span-1 desk:row-start-auto desk:text-text">
                      {person.weekly.length === 0 ? (
                        <Trans>No weekly hours</Trans>
                      ) : (
                        summary(person.weekly, person.breaks)
                      )}
                    </span>
                    <span className="hidden text-meta text-muted desk:inline">
                      {count === 0
                        ? t`no exceptions`
                        : t({
                            message: plural(count, { one: '# exception', other: '# exceptions' }),
                          })}
                    </span>
                    {manage && (
                      <Button
                        aria-label={t`Change ${name}’s week`}
                        onPress={() => setEditing(person)}
                      >
                        <Edit size={16} aria-hidden="true" />
                        <span aria-hidden="true">
                          <Trans>Change</Trans>
                        </span>
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Section>
      </div>
      {location !== undefined && manage && (
        <>
          <PersonDialog
            person={editing}
            locationId={location.id}
            onClose={() => setEditing(null)}
          />
          <NobodyDialog
            isOpen={nobody}
            locationId={location.id}
            zone={zone}
            today={today}
            onClose={() => setNobody(false)}
          />
        </>
      )}
    </>
  );
}
