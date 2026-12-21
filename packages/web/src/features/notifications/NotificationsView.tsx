import { Archive, Settings, TrashCan } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { errorMessage, type Notification, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { type DayKey, dayBefore, useDates } from '../../app/dates.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { NOTIFICATIONS_KEY } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button, buttonClass } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { useArchivedPrinterIds } from '../archive/queries.ts';
import { groupByDay, groupRepeats, type NotificationGroup } from './groups.ts';
import { useClosedText, useKindLook, useNotificationText, useSubject } from './kinds.tsx';
import {
  recentNotificationsQuery,
  unreadNotificationsQuery,
  useMarkRead,
} from './notifications.ts';

/** "Today", "Yesterday" or the date, by the calendar of the user's time zone. */
function useDayTitle(): (day: DayKey, now: Date) => string {
  const { t } = useLingui();
  const dates = useDates();
  return (day, now) => {
    const today = dates.day(now);
    if (day === today) return t`Today`;
    if (day === dayBefore(today)) return t`Yesterday`;
    return dates.calendarDay(day, {
      day: 'numeric',
      month: 'long',
      ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }),
    });
  };
}

/** "3 new": what was unread when the page showed it. */
function useNewText(): (count: number) => string {
  const { t } = useLingui();
  return (count) => t({ message: plural(count, { one: '# new', other: '# new' }) });
}

/** Whether the page is in view; a hidden tab marks nothing as read. */
function usePageVisible(): boolean {
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible');
  useEffect(() => {
    const update = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  return visible;
}

/**
 * One line: what happened to which printer, in plain words, and when; repeats show as "×3". The whole
 * line leads to the printer. A new line has a dot and a bold name. A closed line (its state has ended)
 * is muted all through and adds "Closed: plate cleared" to the description; it is never new. `day`
 * goes before the time when the line is not under its own day's heading ("Yesterday, 20:16").
 */
function NotificationLine({
  group,
  isNew,
  day,
}: {
  group: NotificationGroup;
  isNew: boolean;
  day?: string | null;
}) {
  const { t } = useLingui();
  const dates = useDates();
  const look = useKindLook()(group.latest.kind);
  const say = useNotificationText();
  const closedText = useClosedText();
  const subject = useSubject();
  const archived = useArchivedPrinterIds();
  const Icon = look.icon;
  const { latest } = group;
  const closed = latest.closedAt !== null;
  const isArchived = latest.printerId !== null && archived.has(latest.printerId);
  const time = dates.time(new Date(latest.createdAt));
  const content = (
    <>
      <Icon
        size={16}
        aria-hidden="true"
        className={`mt-0.5 shrink-0 ${closed ? 'text-muted' : look.tone}`}
      />
      <span className="flex min-w-0 grow flex-col gap-0.5">
        <span className="flex flex-wrap items-baseline gap-x-2">
          <span
            className={
              closed
                ? 'font-medium text-muted'
                : isNew
                  ? 'font-semibold text-text'
                  : 'font-medium text-text'
            }
          >
            {subject(latest)}
          </span>
          {isArchived && (
            <span className="inline-flex items-center gap-1 text-meta text-muted">
              <Archive size={16} aria-hidden="true" />
              <Trans>archived</Trans>
            </span>
          )}
          {group.count > 1 && <span className="mono text-meta text-muted">×{group.count}</span>}
          {isNew && <span className="sr-only">, {t`new`}</span>}
        </span>
        {/* The closing gets a line of its own, so it never reads as part of the description. */}
        <span className="flex flex-col gap-0.5">
          <span className={isNew ? 'text-text' : 'text-muted'}>{say(latest)}</span>
          {closed && <span className="text-muted">{closedText(latest.closedReason)}</span>}
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-2">
        {isNew && <span aria-hidden="true" className="size-2 rounded-full bg-brass-hi" />}
        <time dateTime={latest.createdAt} className="mono text-meta text-muted">
          {day == null ? time : t`${day}, ${time}`}
        </time>
      </span>
    </>
  );
  const line = 'flex min-h-14 items-start gap-3 px-1 py-2.5';
  return (
    <li className="border-rule border-t">
      {latest.kind === 'one_off_waiting' && latest.upload != null ? (
        // The same place the bot's link leads: Print once of the file on the plates page.
        <Link
          to="/plates"
          search={{ printOnce: latest.upload.uploadId }}
          className={`${line} no-underline hover:bg-surface-hover`}
        >
          {content}
        </Link>
      ) : latest.kind === 'ai_key_expiring' || latest.kind === 'ai_key_rejected' ? (
        // Where the key is replaced: Farm settings, External services, AI.
        <Link
          to="/settings"
          search={{ tab: 'external-services', section: 'ai' }}
          className={`${line} no-underline hover:bg-surface-hover`}
        >
          {content}
        </Link>
      ) : latest.printerId === null ? (
        <div className={line}>{content}</div>
      ) : isArchived ? (
        <Link
          to="/archive/$printerId"
          params={{ printerId: latest.printerId }}
          className={`${line} no-underline hover:bg-surface-hover`}
        >
          {content}
        </Link>
      ) : (
        <Link
          to="/printers/$printerId"
          params={{ printerId: latest.printerId }}
          className={`${line} no-underline hover:bg-surface-hover`}
        >
          {content}
        </Link>
      )}
    </li>
  );
}

/** Newest first, ties by id, as the server sorts them. */
function newestFirst(a: Notification, b: Notification): number {
  return b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id);
}

/**
 * The notification centre (spec 4.8.1a): every notification I have not read under "New", however old,
 * repeats collapsed; then the history by day under "Earlier". What the page shows is marked read for
 * me once it is in view; it stays under "New" until the page is left. Someone with
 * `notifications.manage` can delete every notification for everyone.
 */
export function NotificationsView() {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const me = useMe().data;
  const now = useNow(60_000);
  const dates = useDates();
  const dayTitle = useDayTitle();
  const newText = useNewText();
  const markRead = useMarkRead();
  const visible = usePageVisible();
  const allowed = me != null && can(me, 'notifications.view');
  const mayDelete = me != null && can(me, 'notifications.manage');
  const unread = useQuery({ ...unreadNotificationsQuery(api), enabled: allowed });
  const recent = useQuery({ ...recentNotificationsQuery(api), enabled: allowed });
  /** Unread when this page first showed them: new for this visit, even once they are read. */
  const [seen, setSeen] = useState<ReadonlyMap<string, Notification>>(new Map());
  const requested = useRef(new Set<string>());
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [deleting, setDeleting] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a retry re-runs it through `attempt`
  useEffect(() => {
    if (!visible || unread.data === undefined) return;
    // The lists are fetched apart: one that closed since is no news, and nothing to read.
    const fresh = unread.data.filter(
      (item) => item.closedAt === null && !requested.current.has(item.id),
    );
    if (fresh.length === 0) return;
    for (const item of fresh) requested.current.add(item.id);
    setSeen((previous) => new Map([...previous, ...fresh.map((item) => [item.id, item] as const)]));
    const ids = fresh.map((item) => item.id);
    void markRead(ids).then((ok) => {
      setFailed(!ok);
      if (!ok) for (const id of ids) requested.current.delete(id);
    });
  }, [visible, unread.data, attempt]);

  async function deleteAll(): Promise<string | null> {
    const { response, error } = await api.DELETE('/api/notifications');
    if (!response.ok) {
      return errorMessage(error) ?? t`The server did not delete the notifications.`;
    }
    setSeen(new Map());
    requested.current.clear();
    await queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_KEY });
    return null;
  }

  if (!allowed) {
    return (
      <>
        <PageHeader title={t`Notifications`} />
        <p className="m-0 text-muted">
          <Trans>You do not have access to notifications.</Trans>
        </p>
      </>
    );
  }

  const loaded = unread.data !== undefined && recent.data !== undefined;
  // An empty history means nothing exists any more (someone deleted all): drop what this visit kept.
  const newItems = new Map(recent.data?.length === 0 ? [] : seen);
  for (const item of unread.data ?? []) newItems.set(item.id, item);
  // A notification that closed since this visit began, or that the lists show out of step, is history.
  for (const item of recent.data ?? []) if (item.closedAt !== null) newItems.delete(item.id);
  for (const [id, item] of newItems) if (item.closedAt !== null) newItems.delete(id);
  const fresh = [...newItems.values()].sort(newestFirst);
  const earlier = (recent.data ?? []).filter((item) => !newItems.has(item.id));
  const today = dates.day(now);
  const empty = loaded && fresh.length === 0 && earlier.length === 0;

  const days = (
    <ol className="m-0 flex list-none flex-col gap-4 p-0">
      {groupByDay(earlier, dates.day).map((day) => (
        <li key={day.day} className="flex flex-col">
          <h3 className="m-0 pb-2 font-medium text-meta text-muted">{dayTitle(day.day, now)}</h3>
          <ul className="m-0 list-none border-rule border-b p-0">
            {day.rows.map((group) => (
              <NotificationLine key={group.key} group={group} isNew={false} />
            ))}
          </ul>
        </li>
      ))}
    </ol>
  );

  return (
    <>
      <PageHeader
        title={t`Notifications`}
        summary={fresh.length === 0 ? null : <span>{newText(fresh.length)}</span>}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {mayDelete && loaded && !empty && (
              <Button onPress={() => setDeleting(true)}>
                <TrashCan size={16} aria-hidden="true" />
                <Trans>Delete all</Trans>
              </Button>
            )}
            {/* A kiosk has no settings of its own to open. */}
            {me?.kiosk == null && (
              <Link
                to="/notification-settings"
                aria-label={t`Notification settings`}
                title={t`Notification settings`}
                className={buttonClass('plain', 'icon')}
              >
                <Settings size={20} aria-hidden="true" />
              </Link>
            )}
          </div>
        }
      />
      {failed && (
        <Alert tone="error">
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Trans>Could not mark the notifications as read.</Trans>
            <Button variant="plain" onPress={() => setAttempt((count) => count + 1)}>
              <Trans>Try again</Trans>
            </Button>
          </span>
        </Alert>
      )}
      <section aria-label={t`Notification list`} className="flex max-w-[62.5rem] flex-col gap-6">
        {!loaded ? (
          <p
            role={unread.isError || recent.isError ? 'alert' : 'status'}
            className="m-0 py-4 text-muted"
          >
            {unread.isError || recent.isError ? (
              <Trans>Could not load the notifications.</Trans>
            ) : (
              <Trans>Loading the notifications…</Trans>
            )}
          </p>
        ) : empty ? (
          <p className="m-0 py-4 text-muted">
            <Trans>No notifications yet.</Trans>
          </p>
        ) : fresh.length === 0 ? (
          days
        ) : (
          <>
            <section aria-labelledby="notifications-new" className="flex flex-col">
              <h2 id="notifications-new" className="m-0 pb-2 font-semibold text-meta text-text">
                <Trans>New</Trans>
              </h2>
              <ul className="m-0 list-none border-rule border-b p-0">
                {groupRepeats(fresh).map((group) => {
                  const day = dates.day(new Date(group.latest.createdAt));
                  return (
                    <NotificationLine
                      key={group.key}
                      group={group}
                      isNew
                      day={day === today ? null : dayTitle(day, now)}
                    />
                  );
                })}
              </ul>
            </section>
            {earlier.length > 0 && (
              <section aria-labelledby="notifications-earlier" className="flex flex-col">
                <h2
                  id="notifications-earlier"
                  className="m-0 pb-2 font-semibold text-meta text-text"
                >
                  <Trans>Earlier</Trans>
                </h2>
                {days}
              </section>
            )}
          </>
        )}
      </section>
      <ConfirmDialog
        title={t`Delete all notifications?`}
        isOpen={deleting}
        onClose={() => setDeleting(false)}
        confirmLabel={t`Delete all`}
        confirmIcon={TrashCan}
        onConfirm={deleteAll}
      >
        <Trans>This deletes every notification for everyone.</Trans>
      </ConfirmDialog>
    </>
  );
}
