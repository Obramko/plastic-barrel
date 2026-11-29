import { Add, Edit, Location as LocationIcon, Time } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { hoursQuery, type LocationView, locationsQuery } from '../../app/locations.ts';
import { placesQuery, printersQuery } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { dayRuns, type IsoDay, useDayNames, useWeekSummary } from '../schedule/WeeklyEditor.tsx';
import { LocationDialog } from './LocationDialog.tsx';
import { StaffedHoursDialog } from './StaffedHoursDialog.tsx';

/** "today 07:40", "yesterday 19:15", or the date for anything older. */
function useLastVisit(): (at: string | null) => string {
  const { t } = useLingui();
  const dates = useDates();
  const now = useNow(60_000);
  return (at) => {
    if (at === null) return t`Nobody has visited yet`;
    const when = new Date(at);
    const time = dates.time(when);
    const day = dates.day(when);
    if (day === dates.day(now)) return t`today ${time}`;
    if (day === dates.day(new Date(now.getTime() - 86_400_000))) return t`yesterday ${time}`;
    return dates.format(when, {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  };
}

function Row({
  label,
  children,
  action,
}: {
  label: string;
  children: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="grid grid-cols-1 items-center gap-x-4 gap-y-1 border-rule border-t px-4 py-3 desk:grid-cols-[9.5rem_minmax(0,1fr)_auto]">
      <span className="text-muted">{label}</span>
      <span className="min-w-0">{children}</span>
      {action}
    </div>
  );
}

function LocationCard({
  location,
  farmZone,
  manage,
  onEdit,
  onHours,
}: {
  location: LocationView;
  farmZone: string;
  manage: boolean;
  onEdit: () => void;
  onHours: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const summary = useWeekSummary();
  const shortDays = useDayNames('short');
  const lastVisit = useLastVisit();
  const hours = useQuery(hoursQuery(api, location.id));
  const places = (useQuery(placesQuery(api)).data ?? []).filter(
    (place) => place.locationId === location.id,
  ).length;
  const printers = (useQuery(printersQuery(api)).data ?? []).filter(
    (printer) => printer.location.id === location.id,
  ).length;
  const name = location.name;
  const zone = location.timeZone;
  const titleId = `location-${location.id}`;
  return (
    <section
      aria-labelledby={titleId}
      className="flex flex-col rounded-surface border border-rule bg-surface"
    >
      <div className="flex items-start gap-3 px-4 py-3">
        <span
          aria-hidden="true"
          className="flex size-9 shrink-0 items-center justify-center rounded-control bg-ground text-brass"
        >
          <LocationIcon size={16} />
        </span>
        <div className="flex min-w-0 grow flex-col">
          <div className="flex flex-wrap items-center gap-2">
            <h3 id={titleId} className="m-0 font-semibold text-label">
              {name}
            </h3>
            {location.isDefault && (
              <span className="rounded-full bg-brass-tint px-2 py-0.5 text-meta text-brass-hi">
                <Trans>Default</Trans>
              </span>
            )}
          </div>
          <span className="text-meta text-muted">
            {zone === null ? (
              <Trans>Follows the farm’s zone: {farmZone}</Trans>
            ) : (
              <Trans>Time zone {zone}</Trans>
            )}
          </span>
        </div>
        {manage && (
          <Button variant="quiet" aria-label={t`Edit ${name}`} onPress={onEdit}>
            <Edit size={16} aria-hidden="true" />
            <span aria-hidden="true">
              <Trans>Edit</Trans>
            </span>
          </Button>
        )}
      </div>
      <Row
        label={t`Working hours`}
        action={
          manage && (
            <Button onPress={onHours}>
              <Time size={16} aria-hidden="true" />
              <Trans>Working hours</Trans>
            </Button>
          )
        }
      >
        {hours.data === undefined ? (
          <span className="text-muted">…</span>
        ) : hours.data.weekly.length === 0 ? (
          <span className="text-muted">
            <Trans>Not set. This location has no visits.</Trans>
          </span>
        ) : (
          <>
            {summary(hours.data.weekly, hours.data.breaks)}
            {hours.data.assumedDays.length > 0 && (
              <>
                {' · '}
                {t`someone may be there: ${dayRuns(hours.data.assumedDays as IsoDay[], shortDays)}`}
              </>
            )}
          </>
        )}
      </Row>
      <Row label={t`Places and printers`}>
        {t({
          message: plural(places, { one: '# place', other: '# places' }),
        })}
        {', '}
        {t({
          message: plural(printers, { one: '# printer', other: '# printers' }),
        })}
      </Row>
      <Row label={t`Last visit`}>{lastVisit(location.lastVisitAt)}</Row>
    </section>
  );
}

export interface LocationsPanelProps {
  /** The farm’s time zone, which locations without their own follow. */
  farmZone: string;
}

/**
 * Farm settings > Locations (plan Task 0.4): every site with its time zone, staffed hours, places,
 * printers and last visit. A yellow strip warns while the farm’s zone is still UTC, as visits and
 * schedules would run on the wrong clock (M10).
 */
export function LocationsPanel({ farmZone }: LocationsPanelProps) {
  const api = useApi();
  const me = useMe().data;
  const manage = me != null && can(me, 'locations.manage');
  const locations = useQuery(locationsQuery(api));
  const [editing, setEditing] = useState<LocationView | 'new' | null>(null);
  const [hoursOf, setHoursOf] = useState<LocationView | null>(null);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="m-0 max-w-prose text-muted">
          <Trans>
            A location is a site with its own clock, places, printers and people on shift.
          </Trans>
        </p>
        {manage && (
          <Button onPress={() => setEditing('new')}>
            <Add size={16} aria-hidden="true" />
            <Trans>Add location</Trans>
          </Button>
        )}
      </div>
      {farmZone === 'UTC' && (
        <Alert tone="warning">
          <Trans>
            The farm’s time zone still uses UTC. Set the farm’s own zone in General, or give each
            location its zone, so staffed hours, schedules and visits run on the right clock.
          </Trans>
        </Alert>
      )}
      {locations.data === undefined ? (
        <p role={locations.isError ? 'alert' : 'status'} className="m-0 text-muted">
          {locations.isError ? (
            <Trans>Could not load the locations.</Trans>
          ) : (
            <Trans>Loading the locations…</Trans>
          )}
        </p>
      ) : (
        <div className="flex max-w-[52rem] flex-col gap-4">
          {locations.data.map((location) => (
            <LocationCard
              key={location.id}
              location={location}
              farmZone={farmZone}
              manage={manage}
              onEdit={() => setEditing(location)}
              onHours={() => setHoursOf(location)}
            />
          ))}
        </div>
      )}
      <LocationDialog target={editing} farmZone={farmZone} onClose={() => setEditing(null)} />
      <StaffedHoursDialog
        location={hoursOf}
        zone={hoursOf?.timeZone ?? farmZone}
        onClose={() => setHoursOf(null)}
      />
    </div>
  );
}
