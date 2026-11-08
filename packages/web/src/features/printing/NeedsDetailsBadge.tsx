import { plural } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { CountBadge, type CountBadgeProps } from '../../app/CountBadge.tsx';
import { detailsCountQuery } from './queries.ts';

/** How many prints wait for the numbers of their rejects, on the Needs details link; it follows `run_changed`. */
export function NeedsDetailsBadge({ placement }: Pick<CountBadgeProps, 'placement'>) {
  const { t } = useLingui();
  const count = useQuery(detailsCountQuery(useApi())).data?.count ?? 0;
  const text = t({
    message: plural(count, { one: '# print needs details', other: '# prints need details' }),
  });
  return <CountBadge count={count} text={text} placement={placement} />;
}
