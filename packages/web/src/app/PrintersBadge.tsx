import { plural } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useApi } from './api.ts';
import { CountBadge, type CountBadgeProps } from './CountBadge.tsx';
import { printersWithProblems } from './printerBadge.ts';
import { printersQuery } from './printers.ts';

/**
 * How many printers need attention, on the printers link of the navigation; nothing when none do.
 * It reads the printer list the farm overview and the tab badge already keep fresh, so it adds no
 * request. Mount it only for people with `printers.view`.
 */
export function PrintersBadge({ placement }: Pick<CountBadgeProps, 'placement'>) {
  const { t } = useLingui();
  const printers = useQuery(printersQuery(useApi())).data;
  const count = printers === undefined ? 0 : printersWithProblems(printers);
  // Read as part of the link: "Farm, 2 printers need attention".
  const text = t({
    message: plural(count, {
      one: '# printer needs attention',
      other: '# printers need attention',
    }),
  });
  return <CountBadge count={count} text={text} placement={placement} />;
}
