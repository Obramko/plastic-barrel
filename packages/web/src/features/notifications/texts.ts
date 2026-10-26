import { plural } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';

/**
 * "3 unread", for the page summary and the badge. Kept apart from the notifications page, which
 * loads on demand, so the badge in the navigation does not pull the whole page in.
 */
export function useUnreadText(): (count: number) => string {
  const { t } = useLingui();
  return (count) => t({ message: plural(count, { one: '# unread', other: '# unread' }) });
}
