import {
  Add,
  Cafe,
  Calendar,
  Checkmark,
  ChevronDown,
  Logout,
  PauseOutline,
  Reset,
  Roadmap,
  Time,
  UserFollow,
} from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { readClockTime } from '@plastic-barrel/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { Form, Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import { errorMessage, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { zonedInstant } from '../../app/dates.ts';
import { useDevice } from '../../app/device.ts';
import { VISIT_KEY } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { useSettings } from '../../app/settings.ts';
import { VISIT_FORECAST_KEY } from '../../app/visits.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ClockTimeField } from '../../ui/ClockTimeField.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { addDays, localDay } from './days.ts';
import { ShiftEndQuestion } from './ShiftEndQuestion.tsx';
import { clockIn, useChangeText, useSaidChanges } from './saidChanges.ts';

type Dialog = 'stay' | 'break' | 'dropin' | null;
type Change =
  | { kind: 'stay_until'; until: string }
  | { kind: 'leave_at'; at: string }
  | { kind: 'not_coming' | 'coming'; from: string; to: string };

const clock = clockIn;

export interface QuickChangeProps {
  locationId: string;
  /** The location's time zone, that times are typed in. */
  zone: string;
}

/**
 * Quick changes of your own presence (plan Task 2.6): leaving now, a break until a time (`not_coming`
 * from now, scheduler spec 4.2), staying until a time, not coming tomorrow, dropping by for a while,
 * and a link to your schedule. On a computer they are buttons beside "I'm going"; on a phone one
 * "Presence" menu. Each one is said at once and the forecast
 * follows.
 */
export function QuickChange({ locationId, zone }: QuickChangeProps) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const me = useMe().data;
  const device = useDevice();
  const now = useNow(60_000);
  const dropInMin = useSettings().data?.effective.dropInMin ?? 20;
  const [dialog, setDialog] = useState<Dialog>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setSaid] = useState<string | null>(null);
  /** The answer "Other time…" of the question until when gives, while its dialog is open. */
  const [otherTime, setOtherTime] = useState<((time: string) => Promise<boolean>) | null>(null);
  const today = localDay(now, zone);
  const presence = useQuery({
    queryKey: ['presence', locationId],
    enabled: me != null,
    queryFn: async () => {
      const { data } = await api.GET('/api/presence', { params: { query: { locationId } } });
      return data ?? [];
    },
  });
  // The key starts like the presence one, so a change said here refreshes both.
  const breaks = useQuery({
    queryKey: ['presence', locationId, 'breaks'],
    enabled: me != null,
    queryFn: async () => {
      const { data } = await api.GET('/api/presence/breaks', {
        params: { query: { locationId } },
      });
      return data ?? [];
    },
  });
  const said = useSaidChanges(locationId, undefined, me != null);
  const describe = useChangeText(zone, now);
  if (me == null || !can(me, 'printers.operate')) return null;
  const saidForMe = (said.data ?? []).filter((change) => change.saidBy.userId !== me.id);
  const mineNow = (span: { userId: string | null; from: string; to: string }) =>
    span.userId === me.id &&
    Date.parse(span.from) <= now.getTime() &&
    now.getTime() < Date.parse(span.to);
  const here = (presence.data ?? []).find(mineNow);
  const away = here === undefined ? (breaks.data ?? []).find(mineNow) : undefined;

  async function say(change: Change, done: string): Promise<boolean> {
    setProblem(null);
    try {
      const { data, error } = await api.POST('/api/presence/changes', {
        body: { ...change, locationId },
      });
      if (data === undefined) {
        setProblem(errorMessage(error) ?? t`The server did not take the change.`);
        return false;
      }
      setSaid(done);
      await Promise.all(
        [['presence', locationId], VISIT_FORECAST_KEY, VISIT_KEY].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      );
      return true;
    } catch {
      setProblem(t`Could not reach the server. Try again in a moment.`);
      return false;
    }
  }

  const leave = () => void say({ kind: 'leave_at', at: now.toISOString() }, t`You left.`);
  const tomorrow = () => {
    const day = addDays(today, 1);
    void say(
      {
        kind: 'not_coming',
        from: zonedInstant(day, '00:00', zone).toISOString(),
        to: zonedInstant(addDays(day, 1), '00:00', zone).toISOString(),
      },
      t`You are not coming tomorrow.`,
    );
  };

  const items = [
    { id: 'leave', label: t`Leaving now`, icon: Logout, act: leave },
    { id: 'break', label: t`Break until…`, icon: Cafe, act: () => setDialog('break') },
    { id: 'stay', label: t`Staying until…`, icon: Time, act: () => setDialog('stay') },
    { id: 'tomorrow', label: t`Not coming tomorrow`, icon: Calendar, act: tomorrow },
    { id: 'dropin', label: t`Dropping by…`, icon: Add, act: () => setDialog('dropin') },
  ];
  const until = here === undefined ? '' : clock(new Date(here.to), zone);
  const back = away === undefined ? '' : clock(new Date(away.to), zone);

  return (
    <div className="flex flex-col gap-2">
      {here !== undefined && (
        <span className="inline-flex w-fit items-center gap-1.5 rounded-full bg-done/15 px-2.5 py-1 text-meta text-done">
          <Checkmark size={12} aria-hidden="true" />
          <Trans>You are here until {until}</Trans>
        </span>
      )}
      {away !== undefined && (
        <span className="inline-flex w-fit items-center gap-1.5 text-meta text-muted">
          <PauseOutline size={12} aria-hidden="true" className="text-pause" />
          <Trans>You are on a break until {back}</Trans>
        </span>
      )}
      {saidForMe.length > 0 && (
        <ul aria-label={t`Said for you`} className="m-0 flex list-none flex-col gap-0.5 p-0">
          {saidForMe.map((change) => {
            const name = change.saidBy.username;
            const text = describe(change);
            return (
              <li key={change.id} className="inline-flex items-center gap-1.5 text-meta text-muted">
                <UserFollow size={12} aria-hidden="true" />
                <span>{t`${name} said for you: ${text}`}</span>
              </li>
            );
          })}
        </ul>
      )}
      <ShiftEndQuestion locationId={locationId} onOtherTime={(say) => setOtherTime(() => say)} />
      {device === 'computer' ? (
        <div className="flex flex-wrap items-center gap-1">
          {items.map((item) => {
            const Icon = item.icon;
            return (
              <Button key={item.id} variant="quiet" onPress={item.act}>
                <Icon size={16} aria-hidden="true" />
                {item.label}
              </Button>
            );
          })}
          <Link
            to="/account"
            search={{ tab: 'schedule' }}
            className="inline-flex min-h-11 items-center gap-2 rounded-control px-4 font-medium text-muted no-underline hover:text-text"
          >
            <Roadmap size={16} aria-hidden="true" />
            <Trans>My schedule…</Trans>
          </Link>
        </div>
      ) : (
        <MenuTrigger>
          <Button className="w-fit">
            <Trans>Presence</Trans>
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
              <MenuItem
                id="schedule"
                href="/account?tab=schedule"
                className="flex min-h-11 cursor-pointer items-center gap-2 rounded-control px-3 outline-none data-[focused]:bg-surface-hover"
              >
                <Roadmap size={16} aria-hidden="true" />
                <Trans>My schedule…</Trans>
              </MenuItem>
            </Menu>
          </Popover>
        </MenuTrigger>
      )}
      {done !== null && problem === null && (
        <p role="status" className="m-0 text-meta text-done">
          {done}
        </p>
      )}
      {problem !== null && <Alert tone="error">{problem}</Alert>}
      <TimeDialog
        title={t`Break until`}
        explanation={t`You are away until then: no visit reminders, and prints are planned to finish before or after the break.`}
        field={t`Back at`}
        isOpen={dialog === 'break'}
        onClose={() => setDialog(null)}
        onSay={(time) => {
          const day = time > clock(now, zone) ? today : addDays(today, 1);
          return say(
            {
              kind: 'not_coming',
              from: now.toISOString(),
              to: zonedInstant(day, time, zone).toISOString(),
            },
            t`You are on a break until ${time}.`,
          );
        }}
      />
      <TimeDialog
        title={t`Staying until`}
        explanation={t`Say until when you stay; the visits and reminders follow it.`}
        field={t`Until`}
        isOpen={dialog === 'stay'}
        onClose={() => setDialog(null)}
        onSay={(time) => {
          const day = time > clock(now, zone) ? today : addDays(today, 1);
          return say(
            { kind: 'stay_until', until: zonedInstant(day, time, zone).toISOString() },
            t`You are staying until ${time}.`,
          );
        }}
      />
      <TimeDialog
        title={t`Staying until`}
        explanation={t`Say until when you stay today; the farm plans the last prints of the day for it.`}
        field={t`Until`}
        isOpen={otherTime !== null}
        onClose={() => setOtherTime(null)}
        onSay={(time) => otherTime?.(time) ?? Promise.resolve(false)}
      />
      <DropInDialog
        isOpen={dialog === 'dropin'}
        defaultMin={dropInMin}
        onClose={() => setDialog(null)}
        onSay={(time, min) => {
          const day = time >= clock(now, zone) ? today : addDays(today, 1);
          const from = zonedInstant(day, time, zone);
          return say(
            {
              kind: 'coming',
              from: from.toISOString(),
              to: new Date(from.getTime() + min * 60_000).toISOString(),
            },
            t`You are dropping by at ${time}.`,
          );
        }}
      />
    </div>
  );
}

/** A dialog that asks for one time of day, such as when a stay or a break ends. */
export function TimeDialog({
  title,
  explanation,
  field,
  isOpen,
  onClose,
  onSay,
}: {
  title: string;
  explanation: string;
  field: string;
  isOpen: boolean;
  onClose: () => void;
  onSay: (time: string) => Promise<boolean>;
}) {
  const { t } = useLingui();
  const [time, setTime] = useState('');
  const [pending, setPending] = useState(false);
  return (
    <Modal title={title} isOpen={isOpen} onOpenChange={(open) => !open && onClose()}>
      <Form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          setPending(true);
          void onSay(readClockTime(time) ?? time).then((ok) => {
            setPending(false);
            if (ok) onClose();
          });
        }}
      >
        <p className="m-0 text-muted">{explanation}</p>
        <ClockTimeField
          label={field}
          isRequired
          autoFocus
          value={time}
          onChange={setTime}
          description={t`A time already past today means tomorrow.`}
        />
        <div className="flex justify-end gap-2">
          <Button variant="quiet" onPress={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" variant="brass" isPending={pending}>
            <Trans>Announce</Trans>
          </Button>
        </div>
      </Form>
    </Modal>
  );
}

/** What "For how long" offers, in minutes; "Until…" asks for the end instead. */
const DROP_IN_MINUTES = [10, 20, 30, 45, 60] as const;
const UNTIL = 'until';

/** Minutes from one clock time to the next time the clock shows `end`; 0 when they are the same. */
function minutesBetween(start: string, end: string): number {
  const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
  return (minutes(end) - minutes(start) + 24 * 60) % (24 * 60);
}

/**
 * Asks when someone drops by and for how long (F47): the person picks a length or names the end,
 * since a length nobody chose plans a visit that may not fit. The farm's usual drop-in is only a
 * hint.
 */
export function DropInDialog({
  isOpen,
  defaultMin,
  title,
  explanation,
  onClose,
  onSay,
}: {
  isOpen: boolean;
  /** The farm's usual drop-in, shown as a hint when the end is named. */
  defaultMin: number;
  /** The dialog's title; "Dropping by" by default. */
  title?: string;
  /** What the dialog asks; yours by default. */
  explanation?: string;
  onClose: () => void;
  onSay: (time: string, minutes: number) => Promise<boolean>;
}) {
  const { t } = useLingui();
  const [time, setTime] = useState('');
  /** A length in minutes as text, `UNTIL` while the end is named, or '' before a choice. */
  const [length, setLength] = useState('');
  const [end, setEnd] = useState('');
  const [missing, setMissing] = useState(false);
  const [pending, setPending] = useState(false);
  const options = [
    ...DROP_IN_MINUTES.map((minutes) => ({
      id: String(minutes),
      label: minutes === 60 ? t`1 h` : t`${minutes} min`,
    })),
    { id: UNTIL, label: t`Until…` },
  ];
  return (
    <Modal
      title={title ?? t`Dropping by`}
      isOpen={isOpen}
      onOpenChange={(open) => !open && onClose()}
    >
      <Form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (length === '') {
            setMissing(true);
            return;
          }
          const start = readClockTime(time) ?? time;
          const minutes =
            length === UNTIL ? minutesBetween(start, readClockTime(end) ?? end) : Number(length);
          setPending(true);
          void onSay(start, minutes).then((ok) => {
            setPending(false);
            if (ok) onClose();
          });
        }}
      >
        <p className="m-0 text-muted">
          {explanation ?? (
            <Trans>
              Say when you will be there and for how long. A visit is planned for that time.
            </Trans>
          )}
        </p>
        <div className="w-40">
          <ClockTimeField
            label={t`Starting at`}
            isRequired
            autoFocus
            value={time}
            onChange={setTime}
          />
        </div>
        {length === UNTIL ? (
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-end gap-2">
              <div className="w-40">
                <ClockTimeField
                  label={t`Until`}
                  isRequired
                  // It takes the place of the lengths just pressed, so focus moves into it.
                  autoFocus
                  value={end}
                  onChange={setEnd}
                  validate={(until) =>
                    until !== '' && until === readClockTime(time)
                      ? t`The end must differ from the start.`
                      : null
                  }
                />
              </div>
              <Button variant="quiet" onPress={() => setLength('')}>
                <Reset size={16} aria-hidden="true" />
                <Trans>By minutes</Trans>
              </Button>
            </div>
            <p className="m-0 text-meta text-muted">
              {t`The farm’s usual drop-in is ${defaultMin} minutes.`}
            </p>
          </div>
        ) : (
          <SegmentedControl
            label={t`For how long`}
            layout="stacked"
            options={options}
            value={length}
            onChange={(id) => {
              setLength(id);
              setMissing(false);
            }}
            description={t`Pick one so the visit has time to clear every plate.`}
          />
        )}
        {missing && <Alert tone="error">{t`Choose for how long you drop by.`}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="quiet" onPress={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" variant="brass" isPending={pending}>
            <Trans>Announce</Trans>
          </Button>
        </div>
      </Form>
    </Modal>
  );
}
