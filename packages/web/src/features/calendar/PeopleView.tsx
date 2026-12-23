import { Edit, Moon, User } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { zonedInstant } from '../../app/dates.ts';
import type { LocationView } from '../../app/locations.ts';
import { can, useMe } from '../../app/session.ts';
import { useSettings } from '../../app/settings.ts';
import { VISIT_FORECAST_KEY } from '../../app/visits.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { Section } from '../../ui/Section.tsx';
import { Select } from '../../ui/Select.tsx';
import { PersonPresence } from '../schedule/PersonPresence.tsx';
import { useWeekSummary } from '../schedule/WeeklyEditor.tsx';
import { Swatch } from './DayList.tsx';
import { addDays, COLOURS, localDate, mondayOf } from './data.ts';
import { TeamsSection } from './TeamsSection.tsx';
import { WeekEditorDialog, type WeekOwner } from './WeekEditorDialog.tsx';

const StaffedHoursDialog = lazy(() =>
  import('../locations/StaffedHoursDialog.tsx').then((module) => ({
    default: module.StaffedHoursDialog,
  })),
);

function NobodyDialog({
  location,
  zone,
  today,
  onClose,
}: {
  location: LocationView | null;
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
    if (location === null) return;
    setPending(true);
    const day = addDays(today, 1);
    try {
      const { data, error: refused } = await api.POST('/api/presence/changes', {
        body: {
          kind: 'not_coming',
          locationId: location.id,
          nobody: true,
          from: zonedInstant(day, '00:00', zone).toISOString(),
          to: zonedInstant(addDays(day, 1), '00:00', zone).toISOString(),
        },
      });
      if (data === undefined) {
        setError(errorMessage(refused) ?? t`The server did not take the change.`);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: ['schedules'] });
      void queryClient.invalidateQueries({ queryKey: VISIT_FORECAST_KEY });
      onClose();
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  const name = location?.name ?? '';
  return (
    <Modal
      title={t`Nobody tomorrow: ${name}`}
      isOpen={location !== null}
      onOpenChange={(open) => !open && onClose()}
    >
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

/** Picks a person, and a location when several are shown, to give a week to (spec 7.3). */
function GiveWeekDialog({
  isOpen,
  people,
  locations,
  onPick,
  onClose,
}: {
  isOpen: boolean;
  people: Array<{ userId: string; username: string }>;
  locations: LocationView[];
  onPick: (userId: string, locationId: string) => void;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const [userId, setUserId] = useState('');
  const [locationId, setLocationId] = useState(locations[0]?.id ?? '');
  return (
    <Modal
      title={t`Give someone a week`}
      isOpen={isOpen}
      onOpenChange={(open) => !open && onClose()}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (userId !== '' && locationId !== '') onPick(userId, locationId);
        }}
      >
        <Select
          label={t`Person`}
          layout="stacked"
          value={userId}
          onChange={setUserId}
          options={[
            { id: '', label: t`Choose a person` },
            ...people.map((one) => ({ id: one.userId, label: one.username })),
          ]}
        />
        {locations.length > 1 && (
          <Select
            label={t`Location`}
            layout="stacked"
            value={locationId}
            onChange={setLocationId}
            options={locations.map((l) => ({ id: l.id, label: l.name }))}
          />
        )}
        <div className="flex justify-end gap-2">
          <Button variant="quiet" onPress={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button variant="brass" type="submit" isDisabled={userId === ''}>
            <Trans>Change their week…</Trans>
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * Everyone's week (presence calendar spec 7): per location its staffed hours and each person who
 * works there with their week summarised. `presence.manage` changes a week, gives one to someone
 * with nothing there yet and says "nobody tomorrow"; `locations.manage` changes the staffed hours;
 * `presence.report` and `presence.manage` say on the spot what someone does.
 */
export function PeopleView({
  locations,
  shown,
}: {
  locations: LocationView[];
  shown: string | null;
}) {
  const { t } = useLingui();
  const api = useApi();
  const me = useMe().data;
  const now = useNow(60_000);
  const farmZone = useSettings().data?.farm.timeZone ?? 'UTC';
  const summary = useWeekSummary();
  const zoneOf = (location: LocationView | undefined) => location?.timeZone ?? farmZone;
  const monday = mondayOf(localDate(now, farmZone));
  const weeks = useQueries({
    queries: locations.map((location) => ({
      queryKey: ['schedules', 'week', location.id, monday],
      queryFn: async () => {
        const { data, response } = await api.GET('/api/schedules/week', {
          params: { query: { locationId: location.id, from: monday } },
        });
        if (data === undefined) throw new Error(`GET /api/schedules/week ${response.status}`);
        return data;
      },
    })),
  });
  const [editing, setEditing] = useState<{ owner: WeekOwner; locationId: string } | null>(null);
  const [nobody, setNobody] = useState<LocationView | null>(null);
  const [hours, setHours] = useState<LocationView | null>(null);
  const [giving, setGiving] = useState(false);
  const [picked, setPicked] = useState('');
  const [pickedAt, setPickedAt] = useState(shown ?? locations[0]?.id ?? '');
  if (me == null) return null;
  const manage = can(me, 'presence.manage');
  const report = can(me, 'presence.report');
  const staffing = can(me, 'locations.manage');
  if (weeks.some((week) => week.data === undefined)) {
    return (
      <p role={weeks.some((w) => w.isError) ? 'alert' : 'status'} className="m-0 text-muted">
        {weeks.some((w) => w.isError) ? (
          <Trans>Could not load people’s weeks.</Trans>
        ) : (
          <Trans>Loading people’s weeks…</Trans>
        )}
      </p>
    );
  }
  const loaded = weeks.flatMap((week) => (week.data === undefined ? [] : [week.data]));
  const names = new Map(loaded.flatMap((w) => w.people.map((p) => [p.userId, p.username])));
  const order = [...names].sort(([, a], [, b]) => a.localeCompare(b)).map(([id]) => id);
  const colourOf = (userId: string) => COLOURS[order.indexOf(userId) % COLOURS.length] ?? '';
  const operators = loaded[0]?.operators ?? [];
  const visible = locations.filter((l) => shown === null || l.id === shown);
  const weekAt = (locationId: string) => loaded.find((w) => w.locationId === locationId);
  const presenceAt = locations.find((l) => l.id === (shown ?? pickedAt)) ?? locations[0];
  const subject = operators.find((one) => one.userId === picked);
  const subjectWeek =
    presenceAt === undefined
      ? undefined
      : weekAt(presenceAt.id)?.people.find((p) => p.userId === picked);
  const ownerOf = (one: { userId: string; username: string }, locationId: string): WeekOwner =>
    weekAt(locationId)?.people.find((p) => p.userId === one.userId) ?? {
      ...one,
      weekly: [],
      breaks: [],
    };

  return (
    <div className="flex max-w-[62rem] flex-col gap-6">
      {(manage || report) && presenceAt !== undefined && (
        <Section title={<Trans>Someone’s presence</Trans>} divider={false}>
          <div className="flex flex-wrap items-start gap-4">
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
            {shown === null && locations.length > 1 && (
              <Select
                label={t`Location`}
                labelSize="small"
                layout="stacked"
                className="max-w-80"
                value={presenceAt.id}
                onChange={setPickedAt}
                options={locations.map((l) => ({ id: l.id, label: l.name }))}
              />
            )}
          </div>
          {subject !== undefined && (
            <PersonPresence
              key={`${presenceAt.id}-${subject.userId}`}
              locationId={presenceAt.id}
              zone={zoneOf(presenceAt)}
              person={subject}
              week={subjectWeek ?? null}
              report={report}
              manage={manage}
              onChangeWeek={() =>
                setEditing({ owner: ownerOf(subject, presenceAt.id), locationId: presenceAt.id })
              }
            />
          )}
        </Section>
      )}
      <Section title={<Trans>People and their weeks</Trans>}>
        <div className="flex flex-col gap-6">
          {visible.map((location) => {
            const week = weekAt(location.id);
            const people = week?.people ?? [];
            const staffed = week?.hours ?? [];
            return (
              <div key={location.id} className="flex flex-col">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
                  {visible.length > 1 ? (
                    <h3 className="m-0 text-label font-semibold">{location.name}</h3>
                  ) : (
                    <span />
                  )}
                  {manage && (
                    <Button variant="danger" onPress={() => setNobody(location)}>
                      <Moon size={16} aria-hidden="true" />
                      <Trans>Nobody tomorrow…</Trans>
                    </Button>
                  )}
                </div>
                <ul className="m-0 flex list-none flex-col p-0">
                  <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 border-rule border-t py-2.5 desk:grid-cols-[11rem_minmax(0,1fr)_auto]">
                    <span className="font-semibold">
                      <Trans>Working hours</Trans>
                    </span>
                    <span className="col-span-2 row-start-2 text-muted desk:col-span-1 desk:row-start-auto desk:text-text">
                      {staffed.length === 0 ? (
                        <Trans>None</Trans>
                      ) : (
                        summary(staffed, week?.hoursBreaks)
                      )}
                    </span>
                    {staffing ? (
                      <Button
                        aria-label={t`Change the working hours: ${location.name}`}
                        onPress={() => setHours(location)}
                      >
                        <Edit size={16} aria-hidden="true" />
                        <span aria-hidden="true">
                          <Trans>Change</Trans>
                        </span>
                      </Button>
                    ) : (
                      <span />
                    )}
                  </li>
                  {people.length === 0 && (
                    <li className="border-rule border-t py-2.5 text-muted">
                      <Trans>Nobody works at this location yet.</Trans>
                    </li>
                  )}
                  {people.map((person) => {
                    const name = person.username;
                    return (
                      <li
                        key={person.userId}
                        className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 border-rule border-t py-2.5 desk:grid-cols-[11rem_minmax(0,1fr)_auto]"
                      >
                        <span className="inline-flex min-w-0 items-center gap-2">
                          <Swatch colour={colourOf(person.userId)} />
                          <span className="break-words font-semibold">{name}</span>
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
                        {manage ? (
                          <Button
                            aria-label={t`Change ${name}’s week`}
                            onPress={() => setEditing({ owner: person, locationId: location.id })}
                          >
                            <Edit size={16} aria-hidden="true" />
                            <span aria-hidden="true">
                              <Trans>Change</Trans>
                            </span>
                          </Button>
                        ) : (
                          <span />
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
          {manage && (
            <span>
              <Button onPress={() => setGiving(true)}>
                <User size={16} aria-hidden="true" />
                <Trans>Give someone a week…</Trans>
              </Button>
            </span>
          )}
        </div>
      </Section>
      <TeamsSection
        people={operators.map(({ userId, username }) => ({
          userId,
          name: username,
          colour: colourOf(userId) || 'var(--color-rule)',
        }))}
      />
      <WeekEditorDialog
        person={editing?.owner ?? null}
        locationId={editing?.locationId ?? ''}
        onClose={() => setEditing(null)}
      />
      {giving && (
        <GiveWeekDialog
          isOpen
          people={operators}
          locations={visible}
          onClose={() => setGiving(false)}
          onPick={(userId, locationId) => {
            const one = operators.find((o) => o.userId === userId);
            setGiving(false);
            if (one !== undefined) setEditing({ owner: ownerOf(one, locationId), locationId });
          }}
        />
      )}
      <NobodyDialog
        location={nobody}
        zone={zoneOf(nobody ?? undefined)}
        today={localDate(now, zoneOf(nobody ?? undefined))}
        onClose={() => setNobody(null)}
      />
      {hours !== null && (
        <Suspense fallback={null}>
          <StaffedHoursDialog
            location={hours}
            zone={zoneOf(hours)}
            onClose={() => setHours(null)}
          />
        </Suspense>
      )}
    </div>
  );
}
