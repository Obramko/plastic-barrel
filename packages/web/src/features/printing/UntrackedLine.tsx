import { Trans } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { listLines, type UntrackedEntry, useListText } from '../printer/untracked.ts';
import { filamentProfilesQuery, namedColoursQuery } from '../production/queries.ts';

/** "Not tracked:" and the list, in place of a spool (untracked filament design 9.3). */
export function UntrackedLine({ entries }: { entries: UntrackedEntry[] }) {
  const api = useApi();
  const profiles = useQuery(filamentProfilesQuery(api));
  const named = useQuery(namedColoursQuery(api));
  const listText = useListText();
  return (
    <p className="m-0 min-w-0">
      <span className="font-medium">
        <Trans>Not tracked:</Trans>
      </span>{' '}
      {profiles.data !== undefined &&
        named.data !== undefined &&
        listText(listLines(entries, profiles.data, named.data))}
    </p>
  );
}
