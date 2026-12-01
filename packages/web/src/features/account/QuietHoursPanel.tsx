import { NotificationOff } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { type ChatChannel, type QuietModes, readClockTime } from '@plastic-barrel/core';
import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { type Api, errorMessage, useApi } from '../../app/api.ts';
import { useClock, useNow } from '../../app/clock.ts';
import { dayAfter, useDates } from '../../app/dates.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ClockTimeField } from '../../ui/ClockTimeField.tsx';
import { Section } from '../../ui/Section.tsx';
import { CHANNEL_NAMES, useRunningChannels } from '../notification-settings/channels.ts';
import {
  QuietModesList,
  QuietWeek,
  type QuietWindowValue,
  ReportSwitches,
} from '../notification-settings/QuietSettings.tsx';

type QuietState =
  paths['/api/me/quiet-hours']['get']['responses'][200]['content']['application/json'];
type QuietWindow = QuietState['weekly'][number];

const QUIET_KEY = ['me', 'quiet-hours'] as const;
const DAY_MS = 86_400_000;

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
          Quiet hours apply to all your chats: each shelf goes as by day, without a sound or into
          the morning report, as you choose below. Group chats have their own quiet hours; the app
          is not affected.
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
  const running = useRunningChannels().data ?? [];
  const [weekly, setWeekly] = useState<QuietWindow[]>(stored.weekly);
  const [dangerRings, setDangerRings] = useState(stored.dangerRings);
  const [modes, setModes] = useState<QuietModes>(stored.modes);
  const [reports, setReports] = useState(stored.reports);
  const [state, setState] = useState<'idle' | 'pending' | 'saved' | { error: string }>('idle');
  const channels = running.map((channel) => ({ id: channel, label: CHANNEL_NAMES[channel] }));

  function changed<T>(set: (value: T) => void) {
    return (value: T) => {
      set(value);
      setState('idle');
    };
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setState('pending');
    try {
      const { data, error } = await api.PUT('/api/me/quiet-hours', {
        body: { weekly, dangerRings, modes, reports },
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
    <form aria-label={t`Quiet hours every week`} onSubmit={save} className="flex flex-col gap-6">
      <QuietWeek
        label={t`Quiet hours every week`}
        weekly={weekly}
        onChange={changed((next: QuietWindowValue[]) => setWeekly(next as QuietWindow[]))}
      />
      <QuietModesList
        modes={modes}
        onChange={changed(setModes)}
        dangerRings={dangerRings}
        onDangerRings={changed(setDangerRings)}
      />
      {channels.length > 0 && (
        <ReportSwitches
          channels={channels}
          evening={reports.evening}
          morning={reports.morning}
          onChange={(kind, on) => {
            setReports((previous) => ({ ...previous, [kind]: on as ChatChannel[] }));
            setState('idle');
          }}
        />
      )}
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
