import { plural } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { CountBadge, type CountBadgeProps } from '../../app/CountBadge.tsx';
import { waitingUploadsQuery } from './queries.ts';

/**
 * How many uploaded files wait for a person, on the Plates link (M2b spec 2.4). Mount it only for
 * people with `files.confirm`; the list follows `upload_changed`.
 */
export function UploadsBadge({ placement }: Pick<CountBadgeProps, 'placement'>) {
  const { t } = useLingui();
  const count = useQuery(waitingUploadsQuery(useApi())).data?.length ?? 0;
  const text = t({
    message: plural(count, { one: '# file needs attention', other: '# files need attention' }),
  });
  return <CountBadge count={count} text={text} placement={placement} />;
}
