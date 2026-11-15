import { NotificationOff } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { type Api, errorMessage, useApi } from '../../app/api.ts';
import { useClock, useNow } from '../../app/clock.ts';
import { readClockTime } from '../../app/clockTime.ts';
import { dayAfter, useDates } from '../../app/dates.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { ClockTimeField } from '../../ui/ClockTimeField.tsx';
import { Section } from '../../ui/Section.tsx';
import { Switch } from '../../ui/Switch.tsx';
import { endsNextDay, type IsoDay, TimeInput, useDayNames } from '../schedule/WeeklyEditor.tsx';

type QuietState =
  paths['/api/me/quiet-hours']['get']['responses'][200]['content']['application/json'];
type QuietWindow = QuietState['weekly'][number];

const DAYS: readonly IsoDay[] = [1, 2, 3, 4, 5, 6, 7];
const QUIET_KEY = ['me', 'quiet-hours'] as const;
const DAY_MS = 86_400_000;
/** A new window starts as a night. */
const NIGHT = { from: '23:00', to: '07:00' };

function quietQuery(api: Api) {
  return queryOptions({
    queryKey: QUIET_KEY,
    queryFn: async () => {
      const { data, error } = await api.GET('/api/me/quiet-hours');
      if (data === undefined) throw new Error(errorMessage(error) ?? 'Could not load quiet hours');
      return data;
    },
  });
}

/**
 * Quiet hours (spec 4.8.3a) on the Notifications tab: whether the person is quiet now, "do not
 * disturb" for a while, the week of quiet windows and whether danger to the hardware still rings.
 */
export function QuietHoursPanel() {
  const { t } = useLingui();
  const api = useApi();
  const quiet = useQuery(quietQuery(api));
  return (
    <Section
      title={
        <span className="inline-flex items-center gap-2">
          <NotificationOff size={20} aria-hidden="true" />
          <Trans>Quiet hours</Trans>
        </span>
      }
    >
      <p className="m-0 max-w-prose text-muted">
        <Trans>
          During quiet hours the bot writes to your own chat without a sound. Group chats and the
          app are not affected.
        </Trans>
      </p>
      {quiet.isPending ? (
        <p role="status" className="m-0 text-muted">
          <Trans>Loading your quiet hours…</Trans>
        </p>
      ) : quiet.data === undefined ? (
        <p role="alert" className="m-0">
          {t`Could not load your quiet hours.`}
        </p>
      ) : (
        <>
          <QuietNow state={quiet.data} />
          <DoNotDisturb state={quiet.data} />
          <WeekForm stored={quiet.data} />
        </>
      )}
    </Section>
  );
}

/** One line: quiet now until when, or not, with the next quiet hours. */
function QuietNow({ state }: { state: QuietState }) {
  const dates = useDates();
  const now = useNow(60_000);
  // A time within a day needs no weekday: the next 07:00 is plain enough.
  const at = (iso: string) => {
    const when = new Date(iso);
    return when.getTime() - now.getTime() < DAY_MS
      ? dates.time(when)
      : dates.format(when, {
          weekday: 'short',
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
        });
  };
  if (state.quietUntil !== null) {
    const until = at(state.quietUntil);
    return (
      <p role="status" className="m-0 font-medium">
        <Trans>Quiet now, until {until}.</Trans>
      </p>
    );
  }
  if (state.next === null) {
    return (
      <p role="status" className="m-0 font-medium">
        <Trans>Not quiet now.</Trans>
      </p>
    );
  }
  const from = at(state.next.from);
  const to = at(state.next.to);
  return (
    <p role="status" className="m-0 flex flex-wrap gap-x-1 font-medium">
      <span>
        <Trans>Not quiet now.</Trans>
      </span>
      <span className="text-muted">
        <Trans>
          Next quiet hours: {from} to {to}.
        </Trans>
      </span>
    </p>
  );
}

/** "Do not disturb" for an hour, three hours, until morning or until a typed time, and its end. */
function DoNotDisturb({ state }: { state: QuietState }) {
  const { t } = useLingui();
  const api = useApi();
  const clock = useClock();
  const dates = useDates();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState('');

  async function choose(
    key: string,
    body: { until: string | null } | { morning: true },
  ): Promise<void> {
    setPending(key);
    setError(null);
    try {
      const { data, error: refused } = await api.PUT('/api/me/quiet-hours/until', { body });
      if (data === undefined) {
        setError(errorMessage(refused) ?? t`The server did not take it.`);
        return;
      }
      queryClient.setQueryData(QUIET_KEY, data);
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(null);
    }
  }

  const forHours = (hours: number) =>
    choose(`${hours}h`, {
      until: new Date(clock.now().getTime() + hours * 3_600_000).toISOString(),
    });

  function untilTyped(event: FormEvent) {
    event.preventDefault();
    const time = readClockTime(typed);
    if (time === null) return;
    // A time that has passed today means tomorrow.
    const now = clock.now();
    const today = dates.day(now);
    const at = dates.instant(today, time);
    const until = at > now ? at : dates.instant(dayAfter(today), time);
    void choose('time', { until: until.toISOString() });
  }

  const until = state.until === null ? null : dates.time(new Date(state.until));
  return (
    <div className="flex flex-col gap-3">
      <h3 className="m-0 font-semibold text-label">
        <Trans>Do not disturb</Trans>
      </h3>
      {until !== null && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span>
            <Trans>Do not disturb until {until}.</Trans>
          </span>
          <Button
            variant="plain"
            isPending={pending === 'off'}
            onPress={() => choose('off', { until: null })}
          >
            <Trans>Turn the sound back on</Trans>
          </Button>
        </div>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <Button variant="plain" isPending={pending === '1h'} onPress={() => forHours(1)}>
          <Trans>1 hour</Trans>
        </Button>
        <Button variant="plain" isPending={pending === '3h'} onPress={() => forHours(3)}>
          <Trans>3 hours</Trans>
        </Button>
        <Button
          variant="plain"
          isPending={pending === 'morning'}
          onPress={() => choose('morning', { morning: true })}
        >
          <Trans>Until morning</Trans>
        </Button>
        <form
          aria-label={t`Do not disturb until a time`}
          onSubmit={untilTyped}
          className="flex items-end gap-2"
        >
          <div className="w-36">
            <ClockTimeField
              label={t`Until a time`}
              labelSize="small"
              value={typed}
              onChange={setTyped}
            />
          </div>
          <Button type="submit" variant="plain" isPending={pending === 'time'}>
            <Trans>Set</Trans>
          </Button>
        </form>
      </div>
      {error !== null && <Alert tone="error">{error}</Alert>}
    </div>
  );
}

/** The week of quiet windows and the danger switch, saved together. */
function WeekForm({ stored }: { stored: QuietState }) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const names = useDayNames();
  const [weekly, setWeekly] = useState<QuietWindow[]>(stored.weekly);
  const [dangerRings, setDangerRings] = useState(stored.dangerRings);
  const [state, setState] = useState<'idle' | 'pending' | 'saved' | { error: string }>('idle');
  const windowOf = (day: IsoDay) => weekly.find((window) => window.day === day);
  const monday = windowOf(1);

  function change(next: QuietWindow[]) {
    setWeekly([...next].sort((a, b) => a.day - b.day));
    setState('idle');
  }

  function setDay(day: IsoDay, window: { from: string; to: string } | null) {
    const others = weekly.filter((candidate) => candidate.day !== day);
    change(window === null ? others : [...others, { day, ...window }]);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setState('pending');
    try {
      const { data, error } = await api.PUT('/api/me/quiet-hours', {
        body: { weekly, dangerRings },
      });
      if (data === undefined) {
        setState({ error: errorMessage(error) ?? t`The server did not save your quiet hours.` });
        return;
      }
      queryClient.setQueryData(QUIET_KEY, data);
      setState('saved');
    } catch {
      setState({ error: t`Could not reach the server. Try again in a moment.` });
    }
  }

  return (
    <form aria-label={t`Quiet hours every week`} onSubmit={save} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="m-0 font-semibold text-label">
          <Trans>Every week</Trans>
        </h3>
        <Button
          variant="quiet"
          isDisabled={monday === undefined}
          onPress={() =>
            monday !== undefined &&
            change(DAYS.map((day) => ({ day, from: monday.from, to: monday.to })))
          }
        >
          <Trans>Same as Monday on every day</Trans>
        </Button>
      </div>
      <ul aria-label={t`Quiet hours every week`} className="m-0 flex list-none flex-col p-0">
        {DAYS.map((day) => {
          const window = windowOf(day);
          const name = names[day];
          return (
            <li
              key={day}
              className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 border-rule border-b py-1"
            >
              <Checkbox
                isSelected={window !== undefined}
                onChange={(on) => setDay(day, on ? NIGHT : null)}
                className="w-40"
              >
                {name}
              </Checkbox>
              {window !== undefined && (
                <span className="inline-flex min-h-9 items-center gap-1 rounded-control border border-control-edge px-2.5">
                  <TimeInput
                    label={t`${name} from`}
                    value={window.from}
                    onChange={(from) => setDay(day, { from, to: window.to })}
                  />
                  <span aria-hidden="true">–</span>
                  <TimeInput
                    label={t`${name} to`}
                    value={window.to}
                    onChange={(to) => setDay(day, { from: window.from, to })}
                  />
                  {endsNextDay(window) && (
                    <span className="text-meta text-muted">
                      <Trans>until the next day</Trans>
                    </span>
                  )}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      <div className="flex flex-col gap-1">
        <Switch
          isSelected={dangerRings}
          onChange={(on) => {
            setDangerRings(on);
            setState('idle');
          }}
          aria-describedby="quiet-danger-help"
        >
          <Trans>Danger to the hardware still rings</Trans>
        </Switch>
        <p id="quiet-danger-help" className="m-0 max-w-prose text-meta text-muted">
          <Trans>
            Heaters left on without a print, overheating, a shorted stepper driver and under-voltage
            ring even during quiet hours.
          </Trans>
        </p>
      </div>
      <div className="flex flex-col items-start gap-3">
        <Button type="submit" variant="plain" isPending={state === 'pending'}>
          <Trans>Save quiet hours</Trans>
        </Button>
        {state === 'saved' && (
          <Alert tone="info">
            <Trans>Saved.</Trans>
          </Alert>
        )}
        {typeof state === 'object' && <Alert tone="error">{state.error}</Alert>}
      </div>
    </form>
  );
}
