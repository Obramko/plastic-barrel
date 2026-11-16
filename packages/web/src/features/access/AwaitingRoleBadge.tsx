import { plural } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { CountBadge, type CountBadgeProps } from '../../app/CountBadge.tsx';
import { usersQuery } from './queries.ts';

/**
 * How many people that signing in with Google created still wait for a role, on the Access link
 * (Google spec 5.5). It reads the user list, so only people with `users.manage` get it.
 */
export function AwaitingRoleBadge({ placement }: Pick<CountBadgeProps, 'placement'>) {
  const { t } = useLingui();
  const users = useQuery(usersQuery(useApi())).data ?? [];
  const count = users.filter(
    (user) => user.awaitingRoleSince != null && user.roles.length === 0,
  ).length;
  const text = t({
    message: plural(count, { one: '# waiting for a role', other: '# waiting for a role' }),
  });
  return <CountBadge count={count} text={text} placement={placement} />;
}
