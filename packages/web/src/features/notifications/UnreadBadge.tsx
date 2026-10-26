import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { useUnreadText } from './NotificationsView.tsx';
import { unreadCountQuery } from './notifications.ts';

/** Beyond this the badge says "99+"; the text for screen readers still gives the count. */
const SHOWN_MAX = 99;

export interface UnreadBadgeProps {
  /** `side` sits at the end of a sidebar link, `corner` on the icon of a bottom-bar link. */
  placement: 'side' | 'corner';
}

/** How many notifications are unread, on the navigation link; nothing when all are read. */
export function UnreadBadge({ placement }: UnreadBadgeProps) {
  const count = useQuery(unreadCountQuery(useApi())).data ?? 0;
  const unreadText = useUnreadText();
  if (count === 0) return null;
  const position =
    placement === 'side'
      ? 'h-5 min-w-[22px] px-1.5 text-[12px]'
      : 'absolute top-1.5 left-[calc(50%+6px)] h-[18px] min-w-[18px] px-[5px] text-[11px]';
  return (
    <>
      <span
        aria-hidden="true"
        className={`mono inline-flex items-center justify-center rounded-full bg-check font-medium text-on-check ${position}`}
      >
        {count > SHOWN_MAX ? `${SHOWN_MAX}+` : count}
      </span>
      {/* Read as part of the link: "Notifications, 3 unread". */}
      <span className="sr-only">, {unreadText(count)}</span>
    </>
  );
}
