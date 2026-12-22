import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { RadioGroup } from 'react-aria-components';
import { useApi } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { SearchBox } from '../production/bits.tsx';
import { type SpoolRow, spoolsQuery } from '../production/queries.ts';
import { SPOOL_PAGE, SpoolGroup, SpoolmanState } from '../spools/SpoolPicker.tsx';
import type { FilamentSuggestion } from './queries.ts';

/** Which spools come first in the list, and why. */
export type SpoolOrder = Pick<FilamentSuggestion, 'reason' | 'profileId'> & {
  /** The filament whose spools come first when no plate names one. */
  filamentId: string | null;
};

export interface ChangeSpoolListProps {
  printerId: string;
  order: SpoolOrder;
  /** The spool ticked at first; null for none. */
  spoolId: string | null;
  confirmLabel: string;
  isPending?: boolean;
  onChoose: (row: SpoolRow) => void;
  /** A button beside the main one, such as "Back". */
  aside?: ReactNode;
}

/**
 * The spools of the farm inside a filament change, those that suit first. It is the spool picker cut
 * down to a search and the list: whoever stands at the printer looks for one spool, not a filter.
 */
export function ChangeSpoolList({
  printerId,
  order,
  spoolId,
  confirmLabel,
  isPending = false,
  onChoose,
  aside,
}: ChangeSpoolListProps) {
  const { t } = useLingui();
  const api = useApi();
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(SPOOL_PAGE);
  const [picked, setPicked] = useState<SpoolRow | null>(null);
  const { profileId, filamentId, reason } = order;
  const list = useQuery({
    ...spoolsQuery(api, {
      ...(profileId === null ? {} : { profileId }),
      ...(profileId === null && filamentId !== null ? { firstOf: filamentId } : {}),
      search,
      // Every material: left out, the server would take the profile's.
      material: '',
      limit,
    }),
    placeholderData: keepPreviousData,
  });
  const data = list.data;
  const rows = data === undefined ? [] : [...data.linked.spools, ...data.other.spools];
  const selected = picked ?? rows.find((row) => row.id === spoolId) ?? null;
  const from = selected?.printer != null && selected.printer.id !== printerId ? selected : null;
  const holder = from?.printer ?? null;
  const suits = data?.linked.spools.some((row) => row.link !== 'unknown') === true;
  const more = () => setLimit((value) => value + SPOOL_PAGE);

  return (
    <div className="flex flex-col gap-4">
      <SpoolmanState status={data?.spoolman} />
      <SearchBox
        label={t`Search spools: number, name, colour`}
        value={search}
        onChange={(value) => {
          setSearch(value);
          setLimit(SPOOL_PAGE);
        }}
      />
      {data === undefined ? (
        <p role={list.isError ? 'alert' : 'status'} className="m-0 text-muted">
          {list.isError ? (
            <Trans>Could not load the spools.</Trans>
          ) : (
            <Trans>Loading the spools…</Trans>
          )}
        </p>
      ) : data.found === 0 ? (
        <p className="m-0 text-muted">
          {search === '' ? (
            <Trans>Spoolman has no spools.</Trans>
          ) : (
            <Trans>No spool matches the search.</Trans>
          )}
        </p>
      ) : (
        <RadioGroup
          aria-label={t`Spool`}
          value={selected?.id ?? null}
          onChange={(id) => setPicked(rows.find((row) => row.id === id) ?? null)}
          className="flex max-h-[45dvh] flex-col gap-5 overflow-y-auto"
        >
          {data.linked.count > 0 && (
            <SpoolGroup
              title={
                !suits
                  ? t`All spools`
                  : reason === 'next_slot'
                    ? t`Suit the paused print`
                    : t`Suit the next plate`
              }
              group={data.linked}
              printerId={printerId}
              withProfile={suits}
              onMore={more}
            />
          )}
          {data.other.count > 0 && (
            <SpoolGroup
              title={t`Other spools`}
              group={data.other}
              printerId={printerId}
              withProfile={suits}
              onMore={more}
            />
          )}
        </RadioGroup>
      )}
      {from !== null && holder !== null && (
        <Alert tone={holder.printing ? 'error' : 'warning'}>
          {holder.printing ? (
            <Trans>
              {holder.name} is printing from spool №{from.id}. Pick another spool.
            </Trans>
          ) : (
            <Trans>
              Spool №{from.id} is on {holder.name} now. {holder.name} is left without a known
              filament.
            </Trans>
          )}
        </Alert>
      )}
      <p role="status" className="sr-only">
        {data !== undefined &&
          t({ message: plural(data.found, { one: '# spool found', other: '# spools found' }) })}
      </p>
      <div className="flex gap-2">
        {aside}
        <Button
          variant="brass"
          size="lg"
          className="flex-1"
          isPending={isPending}
          isDisabled={selected === null || holder?.printing === true}
          onPress={() => {
            if (selected !== null) onChoose(selected);
          }}
        >
          {confirmLabel}
        </Button>
      </div>
    </div>
  );
}
