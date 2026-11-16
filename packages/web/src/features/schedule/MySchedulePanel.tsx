import { List, Location as LocationIcon, Roadmap, Time, UserFollow } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError, errorMessage, useApi } from '../../app/api.ts';
import { useDevice } from '../../app/device.ts';
import { locationsQuery, type WeekSchedule } from '../../app/locations.ts';
import { useMe } from '../../app/session.ts';
import { useSettings } from '../../app/settings.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { BreaksEditor } from './BreaksEditor.tsx';
import { ExceptionsList } from './ExceptionsList.tsx';
import { FreeHoursEditor } from './FreeHoursEditor.tsx';
import { type IsoDay, useDayNames, WeeklyEditor } from './WeeklyEditor.tsx';
import { WeekTracks } from './WeekTracks.tsx';

type View = 'rows' | 'tracks';

/** The browser key that keeps the Rows or Tracks choice on this device (README "remembered per device"). */
const VIEW_KEY = 'pb-week-view';

function storedView(): View | null {
  try {
    const value = localStorage.getItem(VIEW_KEY);
    return value === 'rows' || value === 'tracks' ? value : null;
  } catch {
    return null;
  }
}

function storeView(view: View): void {
  try {
    localStorage.setItem(VIEW_KEY, view);
  } catch {
    // A browser that keeps nothing asks again next time.
  }
}

export function myScheduleKey(locationId: string) {
  return ['schedules', 'me', locationId] as const;
}

function WeekForm({
  locationId,
  stored,
  meId,
  zone,
}: {
  locationId: string;
  stored: WeekSchedule & {
    changedBy?: { userId: string | null; username: string } | null;
    changedAt?: string | null;
  };
  meId: string;
  zone: string;
}) {
  const { i18n, t } = useLingui();
  // Someone else changed the week last: the person sees who, until they save it themselves.
  const changer =
    stored.changedBy != null && stored.changedBy.userId !== meId ? stored.changedBy : null;
  const changerName = changer?.username ?? '';
  const changedAt =
    stored.changedAt == null
      ? ''
      : i18n.date(new Date(stored.changedAt), {
          day: 'numeric',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
          timeZone: zone,
        });
  const api = useApi();
  const queryClient = useQueryClient();
  const device = useDevice();
  const short = useDayNames('short');
  const long = useDayNames();
  const [draft, setDraft] = useState(stored.weekly);
  const [breaks, setBreaks] = useState(stored.breaks);
  const [freeHours, setFreeHours] = useState(stored.freeHours);
  const [view, setView] = useState<View>(
    () => storedView() ?? (device === 'phone' ? 'rows' : 'tracks'),
  );
  const [day, setDay] = useState<IsoDay | null>(null);
  const [pending, setPending] = useState(false);
  const [state, setState] = useState<'idle' | 'saved' | string>('idle');
  const dirty =
    JSON.stringify(draft) !== JSON.stringify(stored.weekly) ||
    JSON.stringify(breaks) !== JSON.stringify(stored.breaks) ||
    JSON.stringify(freeHours) !== JSON.stringify(stored.freeHours);

  async function save() {
    setPending(true);
    try {
      const { data, error } = await api.PUT('/api/schedules/me/{locationId}', {
        params: { path: { locationId } },
        body: { weekly: draft, breaks, freeHours },
      });
      if (data === undefined) {
        setState(errorMessage(error) ?? t`The server did not take your week.`);
        return;
      }
      queryClient.setQueryData(myScheduleKey(locationId), data);
      setState('saved');
    } catch {
      setState(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  function addOn(target: IsoDay) {
    const own = draft.filter((stretch) => stretch.day === target);
    const last = own.at(-1);
    setDraft([
      ...draft,
      last === undefined
        ? { day: target, from: '09:00', to: '17:00' }
        : { day: target, from: last.to, to: last.to },
    ]);
    setDay(target);
  }

  return (
    <section aria-labelledby="my-week" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="my-week" className="m-0 font-semibold text-heading">
          <Trans>My week</Trans>
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            label={t`Show the week as`}
            labelHidden
            value={view}
            onChange={(next) => {
              setView(next);
              storeView(next);
            }}
            options={[
              { id: 'rows', label: t`Rows`, icon: List },
              { id: 'tracks', label: t`Tracks`, icon: Roadmap },
            ]}
          />
          <Button
            variant="brass"
            isPending={pending}
            isDisabled={!dirty && state !== 'idle'}
            onPress={() => void save()}
          >
            <Trans>Save</Trans>
          </Button>
        </div>
      </div>
      {view === 'rows' ? (
        <WeeklyEditor
          label={t`My week`}
          flexibleEnd
          value={draft}
          onChange={(next) => {
            setDraft(next);
            setState('idle');
          }}
        />
      ) : (
        <>
          <WeekTracks
            weekly={draft}
            breaks={breaks}
            dayNames={short}
            longNames={long}
            onOpenDay={setDay}
            onAdd={addOn}
          />
          <p className="m-0 flex flex-wrap gap-x-4 gap-y-1 text-meta text-muted">
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden="true" className="h-2 w-3 rounded-sm bg-brass" />
              <Trans>You are here</Trans>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden="true" className="h-2 w-3 rounded-sm bg-busy" />
              <Trans>Continues from the day before</Trans>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden="true" className="h-1 w-3 rounded-sm bg-pause" />
              <Trans>Break</Trans>
            </span>
            <span>
              <Trans>Point at a day to see the hours. Click it to change them.</Trans>
            </span>
          </p>
        </>
      )}
      <BreaksEditor
        label={t`My week`}
        value={breaks}
        onChange={(next) => {
          setBreaks(next);
          setState('idle');
        }}
        weekly={draft}
      />
      <FreeHoursEditor
        label={t`My week`}
        value={freeHours}
        onChange={(next) => {
          setFreeHours(next);
          setState('idle');
        }}
        weekly={draft}
      />
      {changer !== null && (
        <p className="m-0 inline-flex items-center gap-1.5 text-meta text-muted">
          <UserFollow size={14} aria-hidden="true" />
          <Trans>
            {changerName} last changed your week, {changedAt}
          </Trans>
        </p>
      )}
      {state === 'saved' && !dirty && (
        <p role="status" className="m-0 text-done">
          <Trans>Your week is saved.</Trans>
        </p>
      )}
      {state !== 'idle' && state !== 'saved' && <Alert tone="error">{state}</Alert>}
      <Modal
        title={day === null ? '' : long[day]}
        isOpen={day !== null}
        onOpenChange={(open) => {
          if (!open) setDay(null);
        }}
      >
        {day !== null && (
          <div className="flex flex-col gap-4">
            <WeeklyEditor
              label={long[day]}
              days={[day]}
              flexibleEnd
              value={draft}
              onChange={(next) => {
                setDraft(next);
                setState('idle');
              }}
            />
            <p className="m-0 text-meta text-muted">
              <Trans>The change is kept here until you press Save under My week.</Trans>
            </p>
            <div className="flex justify-end">
              <Button variant="brass" onPress={() => setDay(null)}>
                <Trans>Done</Trans>
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </section>
  );
}

/**
 * Account > Schedule (plan Task 2.6): your weekly hours at a location, as rows or as tracks, and
 * your exceptions. Only people who can operate printers make presence; visits and reminders follow
 * the schedule in the location's time zone.
 */
export function MySchedulePanel() {
  const { t } = useLingui();
  const api = useApi();
  const me = useMe().data;
  const locations = useQuery(locationsQuery(api)).data ?? [];
  const farmZone = useSettings().data?.farm.timeZone ?? 'UTC';
  const [chosen, setChosen] = useState<string | null>(null);
  const location =
    locations.find((entry) => entry.id === chosen) ??
    locations.find((entry) => entry.isDefault) ??
    locations[0];
  const week = useQuery({
    queryKey: myScheduleKey(location?.id ?? ''),
    enabled: location !== undefined,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/schedules/me/{locationId}', {
        params: { path: { locationId: location?.id ?? '' } },
      });
      if (data === undefined) throw new ApiError('GET /api/schedules/me', response.status);
      return data;
    },
  });
  if (location === undefined || me == null) {
    return (
      <p className="m-0 text-muted" role="status">
        <Trans>Loading your schedule…</Trans>
      </p>
    );
  }
  const zone = location.timeZone ?? farmZone;
  return (
    <div className="flex max-w-[54rem] flex-col gap-5">
      {locations.length > 1 && (
        <SegmentedControl
          label={t`Location`}
          layout="stacked"
          value={location.id}
          onChange={setChosen}
          options={locations.map((entry) => ({
            id: entry.id,
            label: entry.name,
            icon: LocationIcon,
          }))}
        />
      )}
      <Alert tone="info">
        <span className="inline-flex items-start gap-2">
          <Time size={16} aria-hidden="true" className="sr-only" />
          <Trans>
            Times are in this location’s time zone: {zone}. Visits and reminders follow your
            schedule here.
          </Trans>
        </span>
      </Alert>
      {week.data === undefined ? (
        <p className="m-0 text-muted" role={week.isError ? 'alert' : 'status'}>
          {week.isError ? (
            <Trans>Could not load your schedule.</Trans>
          ) : (
            <Trans>Loading your schedule…</Trans>
          )}
        </p>
      ) : (
        <WeekForm
          key={location.id}
          locationId={location.id}
          stored={week.data}
          meId={me.id}
          zone={zone}
        />
      )}
      <ExceptionsList locationId={location.id} zone={zone} owner={{ kind: 'me', userId: me.id }} />
    </div>
  );
}
