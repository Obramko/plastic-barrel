import { ChevronRight, WarningAlt } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useApi } from '../../app/api.ts';
import { profilesQuery } from '../../app/models.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { Chip, LoadState, ROW, SearchBox, TH } from './bits.tsx';
import { type Part, type Plate, partsQuery, platesQuery } from './queries.ts';

/** "Laser mouse ×2" for each part a version yields. */
export function yieldChips(yields: Record<string, number>, parts: readonly Part[] | undefined) {
  return Object.entries(yields).map(([partId, count]) => {
    const name = parts?.find((part) => part.id === partId)?.name ?? '…';
    return <Chip key={partId}>{`${name} ×${count}`}</Chip>;
  });
}

/** Whether any version of the plate leaves a colour of a part without a slot. */
export function hasUnmapped(plate: Plate): boolean {
  return plate.versions.some((version) => version.unmapped.length > 0);
}

/**
 * The plates list (M2a spec 2.5): what each plate yields, its printer profile and how many versions
 * it has. Plates and versions come from sliced files (M2b), so the list creates nothing.
 */
export function PlatesView() {
  const { t } = useLingui();
  const api = useApi();
  const plates = useQuery(platesQuery(api));
  const parts = useQuery(partsQuery(api));
  const printerProfiles = useQuery(profilesQuery(api));
  const [search, setSearch] = useState('');
  const [archived, setArchived] = useState(false);

  const needle = search.trim().toLocaleLowerCase();
  const listed = (plates.data ?? []).filter(
    (plate) =>
      plate.archived === archived &&
      (needle === '' || plate.name.toLocaleLowerCase().includes(needle)),
  );

  return (
    <>
      <PageHeader
        title={t`Plates`}
        summary={<span>{t`A plate is one sliced file with the parts it prints`}</span>}
      />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <SearchBox
          label={t`Search plates`}
          value={search}
          onChange={setSearch}
          className="w-full max-w-80"
        />
        <Checkbox isSelected={archived} onChange={setArchived}>
          <Trans>Show archived</Trans>
        </Checkbox>
      </div>
      {plates.data === undefined ? (
        <LoadState failed={plates.isError}>
          <Trans>Loading the plates…</Trans>
        </LoadState>
      ) : listed.length === 0 ? (
        <p className="m-0 max-w-prose text-muted">
          {needle !== '' ? (
            <Trans>No plate matches the search.</Trans>
          ) : archived ? (
            <Trans>No plate is archived.</Trans>
          ) : (
            <Trans>No plates yet. A plate is made from a file sliced in your slicer.</Trans>
          )}
        </p>
      ) : (
        <table className="w-full border-collapse">
          <thead>
            <tr>
              <th className={TH}>
                <Trans>Plate</Trans>
              </th>
              <th className={`${TH} hidden sm:table-cell`}>
                <Trans>Yields</Trans>
              </th>
              <th className={`${TH} hidden sm:table-cell`}>
                <Trans>Printer profile</Trans>
              </th>
              <th className={`${TH} text-right`}>
                <Trans>Versions</Trans>
              </th>
            </tr>
          </thead>
          <tbody>
            {listed.map((plate) => (
              <tr key={plate.id} className={ROW}>
                <td className="px-3 py-2">
                  <Link
                    to="/plates/$plateId"
                    params={{ plateId: plate.id }}
                    className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 text-text no-underline hover:text-brass-hi"
                  >
                    <span className="font-medium">{plate.name}</span>
                    {hasUnmapped(plate) && (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-check/40 px-2.5 text-check text-meta">
                        <WarningAlt size={14} aria-hidden="true" />
                        <Trans>does not say which slot prints a new colour</Trans>
                      </span>
                    )}
                  </Link>
                </td>
                <td className="hidden px-3 py-2 sm:table-cell">
                  <span className="flex flex-wrap gap-1">
                    {yieldChips(plate.versions.at(-1)?.yields ?? {}, parts.data)}
                  </span>
                </td>
                <td className="hidden px-3 py-2 sm:table-cell">
                  {printerProfiles.data?.find((entry) => entry.id === plate.printerProfileId)
                    ?.name ?? '…'}
                </td>
                <td className="px-3 py-2">
                  <span className="flex items-center justify-end gap-3">
                    <span className="mono">{plate.versions.length}</span>
                    <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-muted" />
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
