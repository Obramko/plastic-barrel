import {
  Add,
  Cafe,
  Calendar,
  Checkmark,
  ChevronDown,
  Edit,
  Hourglass,
  Login,
  Logout,
  PauseOutline,
  Pedestrian,
  Task,
  Time,
  UserFollow,
} from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import { errorMessage, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { zonedInstant } from '../../app/dates.ts';
import { useDevice } from '../../app/device.ts';
import type { WeeklyBreak, WeeklyFreeHours, WeeklyStretch } from '../../app/locations.ts';
import { VISIT_KEY, visitQuery } from '../../app/printers.ts';
import { useSettings } from '../../app/settings.ts';
import { VISIT_FORECAST_KEY } from '../../app/visits.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { addDays, localDay } from './days.ts';
import { ExceptionsList } from './ExceptionsList.tsx';
import { DropInDialog, TimeDialog } from './QuickChange.tsx';
import { clockIn, useChangeText, useSaidChanges } from './saidChanges.ts';
import { useWeekSummary } from './WeeklyEditor.tsx';

type Dialog = 'here' | 'leave' | 'stay' | 'break' | 'free' | 'dropin' | null;
type Change =
  | { kind: 'stay_until'; until: string }
  | { kind: 'leave_at' | 'busy'; at: string }
  | { kind: 'not_coming' | 'coming' | 'free'; from: string; to: string };

/** The person whose presence is changed, and their week when they have one here. */
export interface PersonPresenceProps {
  locationId: string;
  zone: string;
  person: { userId: string; username: string };
  week: {
    weekly: WeeklyStretch[];
    breaks: WeeklyBreak[];
    freeHours?: WeeklyFreeHours[];
    changedBy: { userId: string | null; username: string } | null;
    changedAt: string | null;
  } | null;
  /** May say on the spot what the person does (`presence.report`). */
  report: boolean;
  /** May change the person's week and exceptions (`presence.manage`). */
  manage: boolean;
  onChangeWeek: () => void;
}

/**
 * Another person's presence, changed for them: the same changes they can say themselves, "I'm going"
 * and being at the farm until a time, with `presence.report`; their week and exceptions with
 * `presence.manage`. Each change records who said it, and the changes said for them today are
 * listed with who said each one. The scheduler and the visits take them as the person's own.
 */
export function PersonPresence({
  locationId,
  zone,
  person,
  week,
  report,
  manage,
  onChangeWeek,
}: PersonPresenceProps) {
  const { i18n, t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const device = useDevice();
  const now = useNow(60_000);
  const summary = useWeekSummary();
  const describe = useChangeText(zone, now);
  const dropInMin = useSettings().data?.effective.dropInMin ?? 20;
  const [dialog, setDialog] = useState<Dialog>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [going, setGoing] = useState(false);
  const name = person.username;
  const today = localDay(now, zone);
  const presence = useQuery({
    queryKey: ['presence', locationId],
    queryFn: async () => {
      const { data } = await api.GET('/api/presence', { params: { query: { locationId } } });
      return data ?? [];
    },
  });
  const breaks = useQuery({
    queryKey: ['presence', locationId, 'breaks'],
    queryFn: async () => {
      const { data } = await api.GET('/api/presence/breaks', {
        params: { query: { locationId } },
      });
      return data ?? [];
    },
  });
  const said = useSaidChanges(locationId, person.userId);
  const visit = useQuery({ ...visitQuery(api), enabled: report });
  const plan = visit.data?.locations.find((entry) => entry.location.id === locationId)?.plan;
  const theirsNow = (span: { userId: string | null; from: string; to: string }) =>
    span.userId === person.userId &&
    Date.parse(span.from) <= now.getTime() &&
    now.getTime() < Date.parse(span.to);
  const here = (presence.data ?? []).find(theirsNow);
  const away = here === undefined ? (breaks.data ?? []).find(theirsNow) : undefined;
  const way = plan?.onMyWay ?? null;
  const onTheWay = way !== null && way.userId === person.userId;
  const at = (iso: string) => clockIn(new Date(iso), zone);
  const until = here === undefined ? '' : at(here.to);
  const back = away === undefined ? '' : at(away.to);
  const since = way === null ? '' : at(way.since);
  const setter = way?.setBy?.username ?? '';

  async function refresh() {
    await Promise.all(
      [['presence', locationId], ['schedules'], VISIT_FORECAST_KEY, VISIT_KEY].map((queryKey) =>
        queryClient.invalidateQueries({ queryKey }),
      ),
    );
  }

  async function say(change: Change, message: string): Promise<boolean> {
    setProblem(null);
    try {
      const { data, error } = await api.POST('/api/presence/changes', {
        body: { ...change, locationId, userId: person.userId },
      });
      if (data === undefined) {
        setProblem(errorMessage(error) ?? t`The server did not take the change.`);
        return false;
      }
      setDone(message);
      await refresh();
      return true;
    } catch {
      setProblem(t`Could not reach the server. Try again in a moment.`);
      return false;
    }
  }

  async function answerGoing() {
    setGoing(true);
    setProblem(null);
    try {
      const query = { query: { locationId, userId: person.userId } };
      const { response, error } = onTheWay
        ? await api.DELETE('/api/visit/on-my-way', { params: query })
        : await api.POST('/api/visit/on-my-way', { params: query });
      if (!response.ok && !(onTheWay && response.status === 404)) {
        setProblem(errorMessage(error) ?? t`The server did not take the change.`);
        return;
      }
      setDone(onTheWay ? t`${name} is not going.` : t`${name} is going.`);
      await refresh();
    } catch {
      setProblem(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setGoing(false);
    }
  }

  /** The day a typed time falls on: today, or tomorrow once it has passed. */
  const dayOf = (time: string) => (time > clockIn(now, zone) ? today : addDays(today, 1));
  const notComing = (day: string, message: string) =>
    void say(
      {
        kind: 'not_coming',
        from: (day === today ? now : zonedInstant(day, '00:00', zone)).toISOString(),
        to: zonedInstant(addDays(day, 1), '00:00', zone).toISOString(),
      },
      message,
    );

  const items = [
    ...(plan?.next != null || onTheWay
      ? [
          {
            id: 'going',
            label: onTheWay
              ? t({ message: 'Not going', context: 'another person' })
              : t({ message: 'Is going', context: 'another person' }),
            icon: Pedestrian,
            act: () => void answerGoing(),
          },
        ]
      : []),
    {
      id: 'here',
      label: t({ message: 'At the farm until…', context: 'another person' }),
      icon: Login,
      act: () => setDialog('here'),
    },
    {
      id: 'leave',
      label: t({ message: 'Leaving now', context: 'another person' }),
      icon: Logout,
      act: () => void say({ kind: 'leave_at', at: now.toISOString() }, t`${name} left.`),
    },
    {
      id: 'leave-at',
      label: t({ message: 'Leaving at…', context: 'another person' }),
      icon: Logout,
      act: () => setDialog('leave'),
    },
    {
      id: 'break',
      label: t({ message: 'Break until…', context: 'another person' }),
      icon: Cafe,
      act: () => setDialog('break'),
    },
    {
      id: 'stay',
      label: t({ message: 'Staying until…', context: 'another person' }),
      icon: Time,
      act: () => setDialog('stay'),
    },
    {
      id: 'free',
      label: t({ message: 'Has time until…', context: 'another person' }),
      icon: Hourglass,
      act: () => setDialog('free'),
    },
    {
      id: 'busy',
      label: t({ message: 'Busy', context: 'another person' }),
      icon: Task,
      act: () => void say({ kind: 'busy', at: now.toISOString() }, t`${name} is busy.`),
    },
    {
      id: 'today',
      label: t({ message: 'Not coming today', context: 'another person' }),
      icon: Calendar,
      act: () => notComing(today, t`${name} is not coming today.`),
    },
    {
      id: 'tomorrow',
      label: t({ message: 'Not coming tomorrow', context: 'another person' }),
      icon: Calendar,
      act: () => notComing(addDays(today, 1), t`${name} is not coming tomorrow.`),
    },
    {
      id: 'dropin',
      label: t({ message: 'Dropping by…', context: 'another person' }),
      icon: Add,
      act: () => setDialog('dropin'),
    },
  ];
  const changedBy = week?.changedBy ?? null;
  const changedAt =
    week?.changedAt == null
      ? ''
      : i18n.date(new Date(week.changedAt), {
          day: 'numeric',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
          timeZone: zone,
        });
  const changer = changedBy?.username ?? '';

  return (
    <section aria-label={t`Presence of ${name}`} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        {here !== undefined && (
          <span className="inline-flex w-fit items-center gap-1.5 rounded-full bg-done/15 px-2.5 py-1 text-meta text-done">
            <Checkmark size={12} aria-hidden="true" />
            <Trans>
              {name} is here until {until}
            </Trans>
          </span>
        )}
        {away !== undefined && (
          <span className="inline-flex w-fit items-center gap-1.5 text-meta text-muted">
            <PauseOutline size={12} aria-hidden="true" className="text-pause" />
            <Trans>
              {name} is on a break until {back}
            </Trans>
          </span>
        )}
        {here === undefined && away === undefined && (
          <span className="text-meta text-muted">
            <Trans>{name} is not here now</Trans>
          </span>
        )}
        {onTheWay && (
          <span className="inline-flex w-fit items-center gap-1.5 text-meta text-text">
            <Pedestrian size={12} aria-hidden="true" />
            {way?.setBy == null ? (
              <Trans>
                {name} is on the way since {since}
              </Trans>
            ) : (
              <Trans>
                {name} is on the way since {since}, said by {setter}
              </Trans>
            )}
          </span>
        )}
      </div>
      {report &&
        (device === 'computer' ? (
          <div className="flex flex-wrap items-center gap-1">
            {items.map((item) => {
              const Icon = item.icon;
              return (
                <Button
                  key={item.id}
                  variant="quiet"
                  isPending={item.id === 'going' && going}
                  onPress={item.act}
                >
                  <Icon size={16} aria-hidden="true" />
                  {item.label}
                </Button>
              );
            })}
          </div>
        ) : (
          <MenuTrigger>
            <Button className="w-fit" isPending={going}>
              <Trans>Change presence</Trans>
              <ChevronDown size={16} aria-hidden="true" />
            </Button>
            <Popover placement="bottom start" className="surface min-w-56 p-1 shadow-surface">
              <Menu
                className="outline-none"
                onAction={(key) => items.find((item) => item.id === key)?.act()}
              >
                {items.map((item) => (
                  <MenuItem
                    key={item.id}
                    id={item.id}
                    className="flex min-h-11 cursor-pointer items-center gap-2 rounded-control px-3 outline-none data-[focused]:bg-surface-hover"
                  >
                    <item.icon size={16} aria-hidden="true" />
                    {item.label}
                  </MenuItem>
                ))}
              </Menu>
            </Popover>
          </MenuTrigger>
        ))}
      {done !== null && problem === null && (
        <p role="status" className="m-0 text-meta text-done">
          {done}
        </p>
      )}
      {problem !== null && <Alert tone="error">{problem}</Alert>}
      <div className="flex flex-col gap-1">
        <h3 className="m-0 font-semibold text-label">
          <Trans>Said in the last day</Trans>
        </h3>
        {said.data === undefined ? (
          <p role={said.isError ? 'alert' : 'status'} className="m-0 text-muted">
            {said.isError ? (
              <Trans>Could not load what was said.</Trans>
            ) : (
              <Trans>Loading what was said…</Trans>
            )}
          </p>
        ) : said.data.length === 0 ? (
          <p className="m-0 text-muted">
            <Trans>Nothing said for {name} in the last day.</Trans>
          </p>
        ) : (
          <ul className="m-0 flex list-none flex-col p-0">
            {said.data.map((change) => {
              const by = change.saidBy.username;
              const when = at(change.saidAt);
              return (
                <li
                  key={change.id}
                  className="flex flex-wrap items-baseline gap-x-3 border-rule border-t py-2"
                >
                  <span>{describe(change)}</span>
                  <span className="inline-flex items-center gap-1 text-meta text-muted">
                    {change.saidBy.userId !== person.userId && (
                      <UserFollow size={14} aria-hidden="true" />
                    )}
                    {change.saidBy.userId === person.userId ? (
                      <Trans>said by them at {when}</Trans>
                    ) : (
                      <Trans>
                        said by {by} at {when}
                      </Trans>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {manage && (
        <>
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="m-0 font-semibold text-label">
                <Trans>Week</Trans>
              </h3>
              <Button aria-label={t`Change ${name}’s week`} onPress={onChangeWeek}>
                <Edit size={16} aria-hidden="true" />
                <span aria-hidden="true">
                  <Trans>Change week</Trans>
                </span>
              </Button>
            </div>
            <p className="m-0">
              {week === null || week.weekly.length === 0 ? (
                <Trans>No weekly hours</Trans>
              ) : (
                summary(week.weekly, week.breaks, week.freeHours)
              )}
            </p>
            {changedBy !== null && (
              <p className="m-0 text-meta text-muted">
                <Trans>
                  Last changed by {changer}, {changedAt}
                </Trans>
              </p>
            )}
          </div>
          <ExceptionsList
            locationId={locationId}
            zone={zone}
            owner={{ kind: 'user', userId: person.userId, username: name }}
          />
        </>
      )}
      <TimeDialog
        title={t({ message: 'At the farm until', context: 'another person' })}
        explanation={t`${name} is at the farm from now until then: visits and reminders count on them.`}
        field={t`Until`}
        isOpen={dialog === 'here'}
        onClose={() => setDialog(null)}
        onSay={(time) =>
          say(
            {
              kind: 'coming',
              from: now.toISOString(),
              to: zonedInstant(dayOf(time), time, zone).toISOString(),
            },
            t`${name} is at the farm until ${time}.`,
          )
        }
      />
      <TimeDialog
        title={t({ message: 'Leaving at', context: 'another person' })}
        explanation={t`Say when ${name} leaves; the visits and reminders follow it.`}
        field={t({ message: 'Leaves at', context: 'another person' })}
        isOpen={dialog === 'leave'}
        onClose={() => setDialog(null)}
        onSay={(time) =>
          say(
            { kind: 'leave_at', at: zonedInstant(dayOf(time), time, zone).toISOString() },
            t`${name} leaves at ${time}.`,
          )
        }
      />
      <TimeDialog
        title={t({ message: 'Break until', context: 'another person' })}
        explanation={t`${name} is away until then: no visit reminders, and prints are planned to finish before or after the break.`}
        field={t({ message: 'Back at', context: 'another person' })}
        isOpen={dialog === 'break'}
        onClose={() => setDialog(null)}
        onSay={(time) =>
          say(
            {
              kind: 'not_coming',
              from: now.toISOString(),
              to: zonedInstant(dayOf(time), time, zone).toISOString(),
            },
            t`${name} is on a break until ${time}.`,
          )
        }
      />
      <TimeDialog
        title={t({ message: 'Staying until', context: 'another person' })}
        explanation={t`Say until when ${name} stays; the visits and reminders follow it.`}
        field={t`Until`}
        isOpen={dialog === 'stay'}
        onClose={() => setDialog(null)}
        onSay={(time) =>
          say(
            { kind: 'stay_until', until: zonedInstant(dayOf(time), time, zone).toISOString() },
            t`${name} is staying until ${time}.`,
          )
        }
      />
      <TimeDialog
        title={t({ message: 'Has time until', context: 'another person' })}
        explanation={t`Until then the farm gives ${name} plates that take attention, such as many small parts to pick off and sort.`}
        field={t`Until`}
        isOpen={dialog === 'free'}
        onClose={() => setDialog(null)}
        onSay={(time) =>
          say(
            {
              kind: 'free',
              from: now.toISOString(),
              to: zonedInstant(dayOf(time), time, zone).toISOString(),
            },
            t`${name} has time until ${time}.`,
          )
        }
      />
      <DropInDialog
        isOpen={dialog === 'dropin'}
        defaultMin={dropInMin}
        title={t({ message: 'Dropping by', context: 'another person' })}
        explanation={t`Say when ${name} will be there. A visit is planned for that time.`}
        onClose={() => setDialog(null)}
        onSay={(time, min) => {
          const day = time >= clockIn(now, zone) ? today : addDays(today, 1);
          const from = zonedInstant(day, time, zone);
          return say(
            {
              kind: 'coming',
              from: from.toISOString(),
              to: new Date(from.getTime() + min * 60_000).toISOString(),
            },
            t`${name} is dropping by at ${time}.`,
          );
        }}
      />
    </section>
  );
}
