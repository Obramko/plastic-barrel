import { plural } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { CountBadge, type CountBadgeProps } from '../../app/CountBadge.tsx';
import { unlinkedProfilesQuery } from './queries.ts';

/**
 * How many filament profiles that plates print with have no filaments linked, on the Filaments link
 * and its Filament profiles section. Mount it only for people with `filaments.map`, who can link them.
 */
export function UnlinkedProfilesBadge({ placement }: Pick<CountBadgeProps, 'placement'>) {
  const { t } = useLingui();
  const count = useQuery(unlinkedProfilesQuery(useApi())).data?.length ?? 0;
  const text = t({
    message: plural(count, {
      one: '# filament profile without filaments',
      other: '# filament profiles without filaments',
    }),
  });
  return <CountBadge count={count} text={text} placement={placement} />;
}
