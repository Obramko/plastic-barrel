import { ArrowLeft, ArrowRight } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { lazy, Suspense, useState } from 'react';
import { useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { locationsQuery } from '../../app/locations.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { can, useMe } from '../../app/session.ts';
import { useSettings } from '../../app/settings.ts';
import { visitForecastQuery } from '../../app/visits.ts';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { PermissionRefusal } from '../access/RequireView.tsx';
import { DayList, type DayListProps, Swatch } from './DayList.tsx';
import {
  addDays,
  type CalendarData,
  calendarDays,
  legendOf,
  localDate,
  mondayOf,
  monthGrid,
  nextMonth,
  previousMonth,
  useCalendar,
} from './data.ts';
import { MonthView, useDayTitle } from './MonthView.tsx';
import type { CalendarSearch, CalendarView } from './search.ts';
import { storedView, storeView } from './viewMemory.ts';

const WeekView = lazy(() =>
  import('./WeekView.tsx').then((module) => ({ default: module.WeekView })),
);
const PeopleView = lazy(() =>
  import('./PeopleView.tsx').then((module) => ({ default: module.PeopleView })),
);

/** The people of the shown locations with their colours (presence calendar spec 2.7). */
function Legend({ data, shown }: { data: CalendarData; shown: string | null }) {
  const { t } = useLingui();
  const people = legendOf(data, shown);
  if (people.length === 0) return null;
  return (
    <ul aria-label={t`Legend`} className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0">
      {people.map((person) => (
        <li key={person.userId} className="inline-flex items-center gap-1.5 text-meta">
          <Swatch colour={person.colour} />
          {person.name}
        </li>
      ))}
    </ul>
  );
}

/**
 * Who is at the farm and when (presence calendar spec 2): a month, a week or the list of people's
 * weeks, for one location or all of them. The view, location and period live in the address; the
 * last view is remembered on this device. Seeing it needs `presence.view`.
 */
export function CalendarPage() {
  const { t, i18n } = useLingui();
  const api = useApi();
  const me = useMe().data;
  const allowed = me != null && can(me, 'presence.view');
  const search: CalendarSearch = useSearch({ strict: false });
  const navigate = useNavigate();
  const now = useNow(60_000);
  const farmZone = useSettings().data?.farm.timeZone ?? 'UTC';
  const locations = useQuery({ ...locationsQuery(api), enabled: allowed }).data;
  const forecast = useQuery({
    ...visitForecastQuery(api),
    enabled: allowed && me != null && can(me, 'printers.view'),
  }).data;
  const view: CalendarView = search.view ?? storedView() ?? 'month';
  const several = (locations?.length ?? 0) > 1;
  const locationId =
    locations === undefined
      ? undefined
      : several && (search.location === undefined || search.location === 'all')
        ? 'all'
        : (
            locations.find((l) => l.id === search.location) ??
            locations.find((l) => l.isDefault) ??
            locations[0]
          )?.id;
  const shown = locationId === 'all' || locationId === undefined ? null : locationId;
  const zoneOf = (id: string | null) =>
    locations?.find((l) => l.id === id)?.timeZone ??
    locations?.find((l) => l.isDefault)?.timeZone ??
    farmZone;
  const today = localDate(now, zoneOf(shown));
  const anchor = search.from ?? today;
  const span =
    view === 'week'
      ? { from: mondayOf(anchor), to: addDays(mondayOf(anchor), 6) }
      : monthGrid(anchor);
  const calendar = useCalendar(span.from, span.to, allowed && view !== 'people');
  const [chosen, setChosen] = useState<string | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const dayTitle = useDayTitle();

  if (!allowed) return <PermissionRefusal title={t`Calendar`} permission="presence.view" />;

  const go = (next: CalendarSearch) =>
    void navigate({ to: '/calendar', search: { ...search, ...next }, replace: true });
  const goPeriod = (from: string | undefined) => {
    setChosen(null);
    const { from: _old, ...rest } = search;
    void navigate({
      to: '/calendar',
      search: from === undefined ? rest : { ...rest, from },
      replace: true,
    });
  };
  const chooseView = (next: CalendarView) => {
    storeView(next);
    go({ view: next });
  };
  const month = anchor.slice(0, 7);
  const period =
    view === 'week'
      ? // "Nov 16 – 22, 2026" in English, "16–22 лист. 2026 р." in Ukrainian.
        new Intl.DateTimeFormat(i18n.locale, {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
          timeZone: 'UTC',
        }).formatRange(new Date(`${span.from}T12:00:00Z`), new Date(`${span.to}T12:00:00Z`))
      : i18n.date(new Date(`${month}-01T12:00:00Z`), {
          month: 'long',
          year: 'numeric',
          timeZone: 'UTC',
        });
  const data = calendar.data;
  const days =
    data === undefined || data.from !== span.from ? undefined : calendarDays(data, shown, forecast);
  const rights: DayListProps['rights'] = {
    meId: me.id,
    operate: can(me, 'printers.operate'),
    manage: can(me, 'presence.manage'),
    hours: can(me, 'presence.manage') || can(me, 'locations.manage'),
  };
  const dayProps: Pick<DayListProps, 'todayAt' | 'rights' | 'operators' | 'weekOf'> = {
    todayAt: (id) => localDate(now, zoneOf(id)),
    rights,
    operators: data?.operators ?? [],
    weekOf: (location, userId) =>
      data?.locations
        .find((l) => l.locationId === location)
        ?.people.find((p) => p.userId === userId),
  };
  const openedDay = days?.find((d) => d.date === opened);

  return (
    <>
      <PageHeader title={t`Calendar`} />
      <div className="flex max-w-[100rem] flex-col gap-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-wrap items-end gap-4">
            <SegmentedControl
              label={t`View`}
              layout="stacked"
              value={view}
              onChange={chooseView}
              options={[
                { id: 'month', label: t`Month` },
                { id: 'week', label: t`Week` },
                { id: 'people', label: t`People` },
              ]}
            />
            {several && locations !== undefined && locationId !== undefined && (
              <SegmentedControl
                label={t`Location`}
                layout="stacked"
                value={locationId}
                onChange={(id) => go({ location: id })}
                options={[
                  { id: 'all', label: t`All` },
                  ...locations.map((l) => ({ id: l.id, label: l.name })),
                ]}
              />
            )}
          </div>
          {view !== 'people' && (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="quiet"
                size="icon"
                aria-label={view === 'week' ? t`The week before` : t`The month before`}
                onPress={() =>
                  goPeriod(view === 'week' ? addDays(span.from, -7) : previousMonth(anchor))
                }
              >
                <ArrowLeft size={16} aria-hidden="true" />
              </Button>
              <span className="min-w-36 text-center font-semibold first-letter:uppercase">
                {period}
              </span>
              <Button
                variant="quiet"
                size="icon"
                aria-label={view === 'week' ? t`The week after` : t`The month after`}
                onPress={() =>
                  goPeriod(view === 'week' ? addDays(span.from, 7) : nextMonth(anchor))
                }
              >
                <ArrowRight size={16} aria-hidden="true" />
              </Button>
              <Button onPress={() => goPeriod(undefined)}>
                {view === 'week' ? <Trans>This week</Trans> : <Trans>Today</Trans>}
              </Button>
            </div>
          )}
        </div>
        {view === 'people' ? (
          <Suspense
            fallback={
              <p role="status" className="m-0 text-muted">
                <Trans>Loading people’s weeks…</Trans>
              </p>
            }
          >
            {locations !== undefined && <PeopleView locations={locations} shown={shown} />}
          </Suspense>
        ) : days === undefined || data === undefined ? (
          <p role={calendar.isError ? 'alert' : 'status'} className="m-0 text-muted">
            {calendar.isError ? (
              <Trans>Could not load the calendar.</Trans>
            ) : (
              <Trans>Loading the calendar…</Trans>
            )}
          </p>
        ) : (
          <>
            <Legend data={data} shown={shown} />
            {view === 'week' ? (
              <Suspense
                fallback={
                  <p role="status" className="m-0 text-muted">
                    <Trans>Loading the calendar…</Trans>
                  </p>
                }
              >
                <WeekView
                  days={days}
                  today={today}
                  grouped={shown === null}
                  chosen={chosen}
                  onChoose={setChosen}
                  onOpen={setOpened}
                />
              </Suspense>
            ) : (
              <MonthView
                days={days}
                month={month}
                today={today}
                grouped={shown === null}
                chosen={chosen}
                onChoose={setChosen}
                onOpen={setOpened}
                {...dayProps}
              />
            )}
          </>
        )}
      </div>
      <Modal
        title={openedDay === undefined ? '' : dayTitle(openedDay.date)}
        isOpen={openedDay !== undefined}
        onOpenChange={(open) => {
          if (!open) setOpened(null);
        }}
      >
        {openedDay !== undefined && (
          <DayList day={openedDay} grouped={shown === null} {...dayProps} />
        )}
      </Modal>
    </>
  );
}
