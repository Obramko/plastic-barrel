import { Add, Calendar, ChevronDown, Edit, Pedestrian, Time, Undo } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { lazy, useState } from 'react';
import { Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { LazyDialog } from '../../ui/LazyDialog.tsx';
import { type DayChange, useDayChange } from './changes.ts';
import {
  type CalendarDay,
  type DayPerson,
  fullHours,
  fullTime,
  type LocationDay,
  type SaidChange,
  shiftsOf,
} from './data.ts';
import type { WeekOwner } from './WeekEditorDialog.tsx';

// The dialogs load when one first opens: the calendar is mostly read.
const HoursDialog = lazy(() =>
  import('./HoursDialog.tsx').then((module) => ({ default: module.HoursDialog })),
);
const WeekEditorDialog = lazy(() =>
  import('./WeekEditorDialog.tsx').then((module) => ({ default: module.WeekEditorDialog })),
);

/** Who may change what from the calendar (presence calendar spec 9.3). */
export interface DayRights {
  meId: string;
  /** Your own day: `printers.operate`. */
  operate: boolean;
  /** Anyone's day and adding people: `presence.manage`. */
  manage: boolean;
  /** The staffed hours: `presence.manage` or `locations.manage`. */
  hours: boolean;
}

export interface DayListProps {
  day: CalendarDay;
  /** Every location shown: each gets its name as a heading. */
  grouped: boolean;
  /** Today's local date at each location, by its id; earlier dates have no controls. */
  todayAt: (locationId: string) => string;
  rights: DayRights;
  operators: Array<{ userId: string; username: string }>;
  /** A person's week at a location, for "Change their week…". */
  weekOf: (locationId: string, userId: string) => WeekOwner | undefined;
}

/** Swatch of a person's colour; the name is always written beside it. */
export function Swatch({ colour }: { colour: string }) {
  return (
    <span
      aria-hidden="true"
      className="inline-block h-2 w-3 shrink-0 rounded-sm"
      style={{ backgroundColor: colour }}
    />
  );
}

const ITEM =
  'flex min-h-11 cursor-pointer items-center gap-2 rounded-control px-3 outline-none data-[focused]:bg-surface-hover';

type Opened =
  | { kind: 'hours'; location: LocationDay; person: DayPerson | null }
  | { kind: 'add'; location: LocationDay }
  | { kind: 'week'; locationId: string; owner: WeekOwner }
  | null;

/** "Barsik said on 14 Nov: until 18:00. That stays in force." (spec 9.6) */
function useSaidNote(zone: string) {
  const { t, i18n } = useLingui();
  const clock = (iso: string) =>
    i18n.date(new Date(iso), {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: zone,
    });
  const day = (iso: string) =>
    i18n.date(new Date(iso), { day: 'numeric', month: 'short', timeZone: zone });
  return (change: SaidChange) => {
    const what = (() => {
      switch (change.kind) {
        case 'stay_until':
          return t`until ${clock(change.at ?? '')}`;
        case 'leave_at':
          return t`leaving at ${clock(change.at ?? '')}`;
        case 'not_coming':
          return t`not coming ${clock(change.from ?? '')}–${clock(change.to ?? '')}`;
        default:
          return t`here ${clock(change.from ?? '')}–${clock(change.to ?? '')}`;
      }
    })();
    const who = change.saidBy.username;
    const when = day(change.saidAt);
    return t`${who} said on ${when}: ${what}. That stays in force.`;
  };
}

function ChangeDayMenu({
  person,
  location,
  rights,
  change,
  onOpen,
  weekOf,
}: {
  person: DayPerson;
  location: LocationDay;
  rights: DayRights;
  change: DayChange;
  onOpen: (opened: Opened) => void;
  weekOf: DayListProps['weekOf'];
}) {
  const { t } = useLingui();
  const note = useSaidNote(location.zone);
  const name = person.name;
  const week = rights.manage ? weekOf(location.locationId, person.userId) : undefined;
  const items = [
    {
      id: 'off',
      icon: Undo,
      label: t`Day off on this day`,
      act: () =>
        void change.set({
          locationId: location.locationId,
          userId: person.userId,
          date: location.date,
          kind: 'off',
        }),
    },
    {
      id: 'other',
      icon: Time,
      label: t`Other hours on this day…`,
      act: () => onOpen({ kind: 'hours', location, person }),
    },
    ...(person.exceptionId === null
      ? []
      : [
          {
            id: 'usual',
            icon: Undo,
            label: t`As scheduled`,
            act: () => void change.remove(person.exceptionId ?? ''),
          },
        ]),
    ...(week === undefined
      ? []
      : [
          {
            id: 'week',
            icon: Calendar,
            label: t`Change ${name}’s week…`,
            act: () => onOpen({ kind: 'week', locationId: location.locationId, owner: week }),
          },
        ]),
  ];
  return (
    <MenuTrigger>
      <Button variant="quiet" isPending={change.pending} aria-label={t`Change the day: ${name}`}>
        <Edit size={16} aria-hidden="true" />
        <span aria-hidden="true">
          <Trans>Change</Trans>
        </span>
        <ChevronDown size={16} aria-hidden="true" />
      </Button>
      <Popover placement="bottom end" className="surface min-w-64 max-w-80 p-1 shadow-surface">
        <Menu
          className="outline-none"
          onAction={(key) => items.find((item) => item.id === key)?.act()}
        >
          {items.map((item) => (
            <MenuItem key={item.id} id={item.id} className={ITEM}>
              <item.icon size={16} aria-hidden="true" />
              {item.label}
            </MenuItem>
          ))}
        </Menu>
        {person.changes.map((said) => (
          <p
            key={`${said.kind}-${said.saidAt}`}
            className="m-0 border-rule border-t px-3 py-2 text-meta text-muted"
          >
            {note(said)}
          </p>
        ))}
      </Popover>
    </MenuTrigger>
  );
}

function HoursMenu({
  location,
  change,
  onOpen,
}: {
  location: LocationDay;
  change: DayChange;
  onOpen: (opened: Opened) => void;
}) {
  const { t } = useLingui();
  if (location.closed) {
    return (
      <Button
        variant="quiet"
        isPending={change.pending}
        onPress={() => void change.remove(location.exceptionId ?? '')}
      >
        <Undo size={16} aria-hidden="true" />
        <Trans>Open</Trans>
      </Button>
    );
  }
  const items = [
    {
      id: 'closed',
      icon: Undo,
      label: t`Closed on this day`,
      act: () =>
        void change.set({
          locationId: location.locationId,
          userId: null,
          date: location.date,
          kind: 'off',
        }),
    },
    {
      id: 'other',
      icon: Time,
      label: t`Other hours on this day…`,
      act: () => onOpen({ kind: 'hours', location, person: null }),
    },
    ...(location.exceptionId === null
      ? []
      : [
          {
            id: 'usual',
            icon: Undo,
            label: t`As scheduled`,
            act: () => void change.remove(location.exceptionId ?? ''),
          },
        ]),
  ];
  return (
    <MenuTrigger>
      <Button variant="quiet" isPending={change.pending} aria-label={t`Change the working hours`}>
        <Edit size={16} aria-hidden="true" />
        <span aria-hidden="true">
          <Trans>Change</Trans>
        </span>
        <ChevronDown size={16} aria-hidden="true" />
      </Button>
      <Popover placement="bottom end" className="surface min-w-64 p-1 shadow-surface">
        <Menu
          className="outline-none"
          onAction={(key) => items.find((item) => item.id === key)?.act()}
        >
          {items.map((item) => (
            <MenuItem key={item.id} id={item.id} className={ITEM}>
              <item.icon size={16} aria-hidden="true" />
              {item.label}
            </MenuItem>
          ))}
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}

/** The line under a person's name: hours, breaks and flexible end, or why they are away. */
function usePersonLine(zone: string) {
  const { t, i18n } = useLingui();
  return (person: DayPerson) => {
    if (person.away?.kind === 'day_off') return t`day off`;
    if (person.away?.kind === 'not_coming') {
      const by = person.away.by ?? '…';
      const at = person.away.at;
      if (at === null) return t`not coming, said by ${by}`;
      const when = i18n.date(new Date(at), {
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
        timeZone: zone,
      });
      return t`not coming, said by ${by} on ${when}`;
    }
    const parts = [fullHours(shiftsOf(person))];
    for (const pause of person.breaks) {
      const span = fullHours([pause]);
      parts.push(t`break ${span}`);
    }
    if (person.latest !== undefined) {
      const latest = fullTime(person.latest);
      parts.push(t`maybe until ${latest}`);
    }
    return parts.join(', ');
  };
}

function LocationPart({
  location,
  grouped,
  past,
  rights,
  change,
  onOpen,
  weekOf,
}: {
  location: LocationDay;
  grouped: boolean;
  past: boolean;
  rights: DayRights;
  change: DayChange;
  onOpen: (opened: Opened) => void;
  weekOf: DayListProps['weekOf'];
}) {
  const line = usePersonLine(location.zone);
  const staffed = fullHours(location.staffed);
  const mayChange = (userId: string) =>
    !past && (userId === rights.meId ? rights.operate || rights.manage : rights.manage);
  return (
    <div className="flex flex-col">
      {grouped && <h3 className="m-0 pb-1 text-label font-semibold">{location.name}</h3>}
      <div className="flex min-h-11 items-center justify-between gap-2">
        <p className="m-0 text-muted">
          {location.closed ? (
            <Trans>The farm is closed: no working hours.</Trans>
          ) : location.staffed.length > 0 ? (
            <Trans>Working hours {staffed}</Trans>
          ) : (
            <Trans>No working hours.</Trans>
          )}
        </p>
        {!past && rights.hours && <HoursMenu location={location} change={change} onOpen={onOpen} />}
      </div>
      {location.people.length === 0 ? (
        <p className="m-0 border-rule border-t py-2.5 text-muted">
          <Trans>Nobody will be there.</Trans>
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {location.people.map((person) => (
            <li
              key={person.userId}
              className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 border-rule border-t py-2"
            >
              <Swatch colour={person.colour} />
              <span className="flex min-w-0 flex-col">
                <span
                  className={`break-words font-medium ${person.away === null ? '' : 'text-faint line-through'}`}
                >
                  {person.name}
                </span>
                <span className="mono text-muted">{line(person)}</span>
              </span>
              {!mayChange(person.userId) ? (
                <span />
              ) : person.away === null ? (
                <ChangeDayMenu
                  person={person}
                  location={location}
                  rights={rights}
                  change={change}
                  onOpen={onOpen}
                  weekOf={weekOf}
                />
              ) : person.away.kind === 'day_off' && person.exceptionId !== null ? (
                <Button
                  variant="quiet"
                  isPending={change.pending}
                  onPress={() => void change.remove(person.exceptionId ?? '')}
                >
                  <Undo size={16} aria-hidden="true" />
                  <Trans>As scheduled</Trans>
                </Button>
              ) : (
                <span />
              )}
            </li>
          ))}
        </ul>
      )}
      {!past && rights.manage && (
        <span className="pt-2">
          <Button onPress={() => onOpen({ kind: 'add', location })}>
            <Add size={16} aria-hidden="true" />
            <Trans>Add a person on this day…</Trans>
          </Button>
        </span>
      )}
    </div>
  );
}

function Visits({ day, grouped }: { day: CalendarDay; grouped: boolean }) {
  const { t } = useLingui();
  if (day.visits.length === 0) return null;
  const names = new Map(day.locations.map((l) => [l.locationId, l.name]));
  return (
    <div className="flex flex-col gap-1">
      <h3 className="m-0 text-label font-semibold">
        <Trans>Planned visits</Trans>
      </h3>
      <ul className="m-0 flex list-none flex-col p-0">
        {day.visits.map((visit) => {
          const printers = visit.printers;
          return (
            <li
              key={`${visit.locationId}-${visit.at}`}
              className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-rule border-t py-2"
            >
              <Pedestrian size={16} aria-hidden="true" className="shrink-0 text-brass-hi" />
              <span className="mono">{fullTime(visit.at)}</span>
              <span className="text-muted">
                {[
                  ...(grouped ? [names.get(visit.locationId) ?? ''] : []),
                  ...(visit.names.length > 0 ? [visit.names.join(', ')] : []),
                  t({ message: plural(printers, { one: '# printer', other: '# printers' }) }),
                ].join(' · ')}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * One day's content (presence calendar spec 9.2): per location the staffed hours, then each person
 * with their hours or why they are away, with the controls the viewer may use (9.3), then the
 * planned visits.
 */
export function DayList({ day, grouped, todayAt, rights, operators, weekOf }: DayListProps) {
  const { t } = useLingui();
  const change = useDayChange();
  const [opened, setOpened] = useState<Opened>(null);
  const close = () => {
    setOpened(null);
    change.clearError();
  };
  const name =
    opened?.kind === 'hours'
      ? (opened.person?.name ?? '')
      : opened?.kind === 'week'
        ? opened.owner.username
        : '';
  const hoursTitle =
    opened?.kind === 'hours'
      ? opened.person === null
        ? t`Working hours on this day`
        : t`${name} on this day`
      : t`Add a person on this day`;
  const save = async (write: Parameters<DayChange['set']>[0]) => {
    if (await change.set(write)) setOpened(null);
  };
  return (
    <div className="flex flex-col gap-4">
      {day.locations.length === 0 && (
        <p className="m-0 text-muted">
          <Trans>Nobody will be there, and no location has working hours.</Trans>
        </p>
      )}
      {day.locations.map((location) => (
        <LocationPart
          key={location.locationId}
          location={location}
          grouped={grouped}
          past={location.date < todayAt(location.locationId)}
          rights={rights}
          change={change}
          onOpen={setOpened}
          weekOf={weekOf}
        />
      ))}
      {change.error !== null && opened === null && <Alert tone="error">{change.error}</Alert>}
      <Visits day={day} grouped={grouped} />
      {opened?.kind === 'hours' && (
        <LazyDialog isOpen title={hoursTitle} onClose={close}>
          <HoursDialog
            title={hoursTitle}
            isOpen
            flexible={opened.person !== null}
            {...(opened.person === null
              ? opened.location.staffed.length > 0
                ? {
                    initial: {
                      from: fullTime(opened.location.staffed[0]?.from ?? 0),
                      to: fullTime(opened.location.staffed.at(-1)?.to ?? 0),
                    },
                  }
                : {}
              : {
                  initial: {
                    from: fullTime(opened.person.pieces[0]?.from ?? 0),
                    to: fullTime(opened.person.pieces.at(-1)?.to ?? 0),
                    ...(opened.person.latest === undefined
                      ? {}
                      : { latest: fullTime(opened.person.latest) }),
                  },
                })}
            pending={change.pending}
            error={change.error}
            onClose={close}
            onSave={(hours) =>
              void save({
                locationId: opened.location.locationId,
                userId: opened.person?.userId ?? null,
                date: opened.location.date,
                kind: 'present',
                from: hours.from,
                to: hours.to,
                instead: true,
                ...(hours.latest === '' ? {} : { latest: hours.latest }),
              })
            }
          />
        </LazyDialog>
      )}
      {opened?.kind === 'add' && (
        <LazyDialog isOpen title={hoursTitle} onClose={close}>
          <HoursDialog
            title={hoursTitle}
            isOpen
            flexible
            people={operators.filter(
              (one) =>
                !opened.location.people.some(
                  (person) => person.userId === one.userId && person.away === null,
                ),
            )}
            pending={change.pending}
            error={change.error}
            onClose={close}
            onSave={(hours) =>
              void save({
                locationId: opened.location.locationId,
                userId: hours.userId,
                date: opened.location.date,
                kind: 'present',
                from: hours.from,
                to: hours.to,
                instead: true,
                ...(hours.latest === '' ? {} : { latest: hours.latest }),
              })
            }
          />
        </LazyDialog>
      )}
      {opened?.kind === 'week' && (
        <LazyDialog isOpen title={t`${name}’s week`} onClose={close}>
          <WeekEditorDialog person={opened.owner} locationId={opened.locationId} onClose={close} />
        </LazyDialog>
      )}
    </div>
  );
}
