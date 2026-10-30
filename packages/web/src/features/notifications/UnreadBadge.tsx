import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { CountBadge, type CountBadgeProps } from '../../app/CountBadge.tsx';
import { unreadCountQuery } from './notifications.ts';
import { useUnreadText } from './texts.ts';

export type UnreadBadgeProps = Pick<CountBadgeProps, 'placement'>;

/** How many notifications are unread, on the navigation link; nothing when all are read. */
export function UnreadBadge({ placement }: UnreadBadgeProps) {
  const count = useQuery(unreadCountQuery(useApi())).data ?? 0;
  const unreadText = useUnreadText();
  // Read as part of the link: "Notifications, 3 unread".
  return <CountBadge count={count} text={unreadText(count)} placement={placement} />;
}
