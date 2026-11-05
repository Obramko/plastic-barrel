import { useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import type { PrintBlockView } from '../../app/blocks.ts';
import { locationsQuery } from '../../app/locations.ts';
import { placesQuery, printersQuery } from '../../app/printers.ts';

/** "Whole farm", or the name of the location, place or printer a block holds on. */
export function useScopeName(): (scope: PrintBlockView['scope']) => string {
  const { t } = useLingui();
  const api = useApi();
  const locations = useQuery(locationsQuery(api)).data ?? [];
  const places = useQuery(placesQuery(api)).data ?? [];
  const printers = useQuery(printersQuery(api)).data ?? [];
  return (scope) => {
    if (scope.kind === 'farm') return t`Whole farm`;
    const list = scope.kind === 'location' ? locations : scope.kind === 'place' ? places : printers;
    return list.find((entry) => entry.id === scope.id)?.name ?? t`Gone`;
  };
}
