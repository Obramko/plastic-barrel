import { CheckmarkOutline } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Fragment, useState } from 'react';
import { type Notification, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { can, useMe } from '../../app/session.ts';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { useKindLook } from './kinds.tsx';
import { notificationsQuery, unreadCountQuery, useMarkRead } from './notifications.ts';

/** "3 unread", for the page summary and the badge. */
export function useUnreadText(): (count: number) => string {
  const { t } = useLingui();
  return (count) => t({ message: plural(count, { one: '# unread', other: '# unread' }) });
}

function startOfDay(at: Date): number {
  return new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
}

/** "Today", "Yesterday" or the date, in the device's time zone. */
function useDayTitle(): (day: number, now: Date) => string {
  const { i18n, t } = useLingui();
  return (day, now) => {
    const today = startOfDay(now);
    if (day === today) return t`Today`;
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
    if (day === yesterday) return t`Yesterday`;
    const date = new Date(day);
    return i18n.date(date, {
      day: 'numeric',
      month: 'long',
      ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
    });
  };
}

/** Consecutive notifications of the same day, newest day first, as the server sorts them. */
function byDay(list: Notification[]): { day: number; items: Notification[] }[] {
  const groups: { day: number; items: Notification[] }[] = [];
  for (const item of list) {
    const day = startOfDay(new Date(item.createdAt));
    const last = groups.at(-1);
    if (last?.day === day) last.items.push(item);
    else groups.push({ day, items: [item] });
  }
  return groups;
}

export interface NotificationRowProps {
  notification: Notification;
  /** Leave out to show the row without a way to mark it read. */
  onMarkRead?: (id: string) => void;
  pending?: boolean;
}

/** One event: what happened to which printer, and when. */
export function NotificationRow({ notification, onMarkRead, pending }: NotificationRowProps) {
  const { i18n, t } = useLingui();
  const look = useKindLook()(notification.kind);
  const Icon = look.icon;
  const name = notification.printerName;
  const unread = notification.readAt === null;
  const at = new Date(notification.createdAt);
  return (
    <li
      className={`flex min-h-13 items-center gap-3 border-line border-t px-4 py-2 ${unread ? 'bg-brass-tint/40' : ''}`}
    >
      <Icon size={16} aria-hidden="true" className={`shrink-0 ${look.tone}`} />
      <div className="flex min-w-0 grow flex-wrap items-baseline gap-x-2 gap-y-0.5">
        {notification.printerId === null ? (
          <span className="font-semibold">{name}</span>
        ) : (
          <Link
            to="/printers/$printerId"
            params={{ printerId: notification.printerId }}
            className="font-semibold text-text no-underline hover:text-brass-hi"
          >
            {name}
          </Link>
        )}
        <span className={unread ? 'text-text' : 'text-muted'}>{look.text}</span>
      </div>
      {unread && onMarkRead !== undefined && (
        <Button
          variant="quiet"
          aria-label={t`Mark ${name} as read`}
          isPending={pending ?? false}
          onPress={() => onMarkRead(notification.id)}
          className="min-w-11 shrink-0 px-0"
        >
          <span aria-hidden="true" className="size-2 rounded-full bg-brass" />
        </Button>
      )}
      <time
        dateTime={notification.createdAt}
        className="mono min-w-11 shrink-0 text-right text-cap text-muted"
      >
        {i18n.date(at, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}
      </time>
    </li>
  );
}

/** The notification centre (spec 7.7): every event, newest first, and what is still unread. */
export function NotificationsView() {
  const { t } = useLingui();
  const api = useApi();
  const me = useMe().data;
  const now = useNow(60_000);
  const dayTitle = useDayTitle();
  const unreadText = useUnreadText();
  const markRead = useMarkRead();
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [failed, setFailed] = useState(false);
  const allowed = me != null && can(me, 'notifications.view');
  const list = useQuery({ ...notificationsQuery(api, unreadOnly), enabled: allowed });
  const count = useQuery({ ...unreadCountQuery(api), enabled: allowed });

  if (!allowed) {
    return (
      <>
        <PageHeader title={t`Notifications`} />
        <p className="panel m-0 p-6 text-muted">
          <Trans>You do not have access to notifications.</Trans>
        </p>
      </>
    );
  }

  const items = list.data ?? [];
  const unreadShown = items.filter((item) => item.readAt === null).map((item) => item.id);

  async function mark(ids: string[]) {
    setFailed(false);
    setPending((previous) => new Set([...previous, ...ids]));
    const ok = await markRead(ids);
    setPending((previous) => new Set([...previous].filter((id) => !ids.includes(id))));
    if (!ok) setFailed(true);
  }

  return (
    <>
      <PageHeader
        title={t`Notifications`}
        summary={count.data === undefined ? null : <span>{unreadText(count.data)}</span>}
        actions={
          <div className="flex flex-wrap items-center gap-3">
            <Checkbox isSelected={unreadOnly} onChange={setUnreadOnly}>
              <Trans>Unread only</Trans>
            </Checkbox>
            <Button
              isDisabled={unreadShown.length === 0}
              isPending={unreadShown.length > 0 && unreadShown.every((id) => pending.has(id))}
              onPress={() => void mark(unreadShown)}
            >
              <CheckmarkOutline size={16} aria-hidden="true" />
              <Trans>Mark all as read</Trans>
            </Button>
          </div>
        }
      />
      {failed && (
        <p role="alert" className="m-0 rounded-nested bg-check-tint px-3 py-2.5 text-check">
          <Trans>Could not mark the notifications as read. Try again.</Trans>
        </p>
      )}
      <section aria-label={t`Notification list`} className="panel max-w-[1000px] overflow-hidden">
        {list.data === undefined ? (
          <p role={list.isError ? 'alert' : 'status'} className="m-0 p-6 text-muted">
            {list.isError ? (
              <Trans>Could not load the notifications.</Trans>
            ) : (
              <Trans>Loading the notifications…</Trans>
            )}
          </p>
        ) : items.length === 0 ? (
          <p className="m-0 p-6 text-muted">
            {unreadOnly ? <Trans>Nothing unread.</Trans> : <Trans>No notifications yet.</Trans>}
          </p>
        ) : (
          <ol className="m-0 list-none p-0">
            {byDay(items).map((group) => (
              <Fragment key={group.day}>
                <li className="px-4 pt-3 pb-1.5 font-medium text-cap text-muted [&:not(:first-child)]:border-line [&:not(:first-child)]:border-t">
                  {dayTitle(group.day, now)}
                </li>
                {group.items.map((item) => (
                  <NotificationRow
                    key={item.id}
                    notification={item}
                    onMarkRead={(id) => void mark([id])}
                    pending={pending.has(item.id)}
                  />
                ))}
              </Fragment>
            ))}
          </ol>
        )}
      </section>
    </>
  );
}
