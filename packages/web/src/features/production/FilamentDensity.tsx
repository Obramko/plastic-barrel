import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { printersQuery } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { LoadState, makerAndMaterial, Swatch, TH } from './bits.tsx';
import { filamentHexes } from './LinkFilamentsDialog.tsx';
import {
  FILAMENT_DENSITY_KEY,
  type FilamentDensity as FilamentDensityRow,
  filamentDensityQuery,
  SPOOLMAN_FILAMENTS_KEY,
} from './queries.ts';

// On a phone each row stacks into a card, and each number names itself.
const CELL = 'flex flex-wrap items-baseline gap-2 px-3 py-1 desk:table-cell desk:py-2.5';
const INLINE = 'text-meta text-muted desk:hidden';
// A card on a phone has one rule under it; rows of the table on a computer have one between them.
const ROW =
  'block border-rule border-b py-2 desk:table-row desk:border-b-0 desk:py-0 desk:[&:not(:last-child)>td]:border-rule desk:[&:not(:last-child)>td]:border-b';

/**
 * The density section of the Filaments page (spec 12.3): each Spoolman filament with its density in
 * Spoolman, the density its used-up spools give and how many spools that is, and below it the
 * density on each printer that has one. Someone with `filaments.density` can write the history's
 * density to Spoolman where the server offers it.
 */
export function FilamentDensity() {
  const { t, i18n } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const me = useMe().data;
  const mayCorrect = me != null && can(me, 'filaments.density');
  const list = useQuery(filamentDensityQuery(api));
  const printers = useQuery(printersQuery(api)).data;
  const printerName = new Map((printers ?? []).map((printer) => [printer.id, printer.name]));
  // Each printer the farm still lists, by name; one it no longer lists prints nothing.
  const onPrinters = (row: FilamentDensityRow) =>
    row.printers
      .flatMap((entry) => {
        const name = printerName.get(entry.printerId);
        return name === undefined ? [] : [{ ...entry, name }];
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  const [correcting, setCorrecting] = useState<FilamentDensityRow | null>(null);

  const density = (value: number) => i18n.number(value, { maximumFractionDigits: 3 });
  const difference = (row: FilamentDensityRow) =>
    row.historyDensity === null || row.density === null || row.density === 0
      ? null
      : i18n.number(row.historyDensity / row.density - 1, {
          style: 'percent',
          signDisplay: 'exceptZero',
          maximumFractionDigits: 1,
        });

  async function correct(row: FilamentDensityRow): Promise<string | null> {
    if (row.historyDensity === null) return null;
    const { data, error } = await api.POST('/api/spoolman/filaments/{id}/density', {
      params: { path: { id: row.id } },
      body: { density: row.historyDensity },
    });
    if (data === undefined) return errorMessage(error);
    queryClient.setQueryData<typeof list.data>(FILAMENT_DENSITY_KEY, (old) =>
      old === undefined
        ? old
        : {
            ...old,
            filaments: old.filaments.map((entry) => (entry.id === data.id ? data : entry)),
          },
    );
    void queryClient.invalidateQueries({ queryKey: SPOOLMAN_FILAMENTS_KEY });
    return null;
  }

  const correctingName = correcting?.name ?? '';
  const correctingTo = correcting?.historyDensity == null ? '' : density(correcting.historyDensity);
  const correctingFrom = correcting?.density == null ? '' : density(correcting.density);

  return (
    <>
      <p className="m-0 max-w-prose text-muted">
        <Trans>
          Spoolman turns the length a printer uses into grams with the filament’s density, so a
          wrong density makes every spool weigh wrong. A used-up spool shows the real one: the grams
          it held over the length it gave. Spools more than 15 % off are left out as bad data, such
          as a spool archived before it was empty. Spools that stood on one printer only also give
          the density on that printer, which holds its extruder and flow; the runout forecast counts
          that printer’s spools with it.
        </Trans>
      </p>
      {list.data === undefined ? (
        <LoadState failed={list.isError}>
          <Trans>Loading the filaments…</Trans>
        </LoadState>
      ) : list.data.spoolman === 'unconfigured' ? (
        <p className="m-0 text-muted">
          <Trans>The farm has no Spoolman. Add it on the External services page.</Trans>
        </p>
      ) : (
        <>
          {list.data.spoolman !== 'available' && (
            <Alert tone="warning">
              <Trans>Spoolman does not answer. These are the last lists it gave.</Trans>
            </Alert>
          )}
          {list.data.filaments.length === 0 ? (
            <p className="m-0 text-muted">
              <Trans>Spoolman has no filaments.</Trans>
            </p>
          ) : (
            <table aria-label={t`Density`} className="block w-full border-collapse desk:table">
              <thead className="hidden desk:table-header-group">
                <tr>
                  <th className={TH}>
                    <Trans>Filament</Trans>
                  </th>
                  <th className={`${TH} text-right`}>
                    <Trans>In Spoolman, g/cm³</Trans>
                  </th>
                  <th className={`${TH} text-right`}>
                    <Trans>From history, g/cm³</Trans>
                  </th>
                  <th className={`${TH} text-right`}>
                    <Trans>Based on</Trans>
                  </th>
                  <th className={TH}>
                    <span className="sr-only">
                      <Trans>Correct</Trans>
                    </span>
                  </th>
                </tr>
              </thead>
              <tbody className="block border-rule border-t desk:table-row-group desk:border-t-0">
                {list.data.filaments.map((row) => {
                  const name = row.name;
                  const change = difference(row);
                  return (
                    <tr key={row.id} className={ROW}>
                      <td className={CELL}>
                        <span className="flex items-center gap-3">
                          <Swatch hexes={filamentHexes(row)} className="size-7" />
                          <span className="flex flex-col">
                            <span className="font-medium">{name}</span>
                            <span className="text-meta text-muted">{makerAndMaterial(row)}</span>
                          </span>
                        </span>
                      </td>
                      <td className={`${CELL} desk:text-right`}>
                        <span className={INLINE} aria-hidden="true">
                          <Trans>In Spoolman, g/cm³:</Trans>
                        </span>
                        <span className="mono">
                          {row.density === null ? '—' : density(row.density)}
                        </span>
                      </td>
                      <td className={`${CELL} desk:text-right`}>
                        <span className={INLINE} aria-hidden="true">
                          <Trans>From history, g/cm³:</Trans>
                        </span>
                        <span className="mono">
                          {row.historyDensity === null ? '—' : density(row.historyDensity)}
                        </span>
                        {change !== null && (
                          <span className="mono text-meta text-muted desk:block">{change}</span>
                        )}
                        {onPrinters(row).length > 0 && (
                          <ul
                            aria-label={t`On printers`}
                            className="m-0 w-full list-none p-0 text-meta text-muted"
                          >
                            {onPrinters(row).map((entry) => {
                              const printer = entry.name;
                              const value = density(entry.density);
                              return (
                                <li key={entry.printerId} className="mono">
                                  {t({
                                    message: plural(entry.spools, {
                                      one: `${printer}: ${value}, # spool`,
                                      other: `${printer}: ${value}, # spools`,
                                    }),
                                  })}
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </td>
                      <td className={`${CELL} desk:text-right`}>
                        <span className="mono">
                          {t({
                            message: plural(row.spools, { one: '# spool', other: '# spools' }),
                          })}
                        </span>
                        {row.discarded > 0 && (
                          <span className="text-meta text-muted desk:block">
                            {t({
                              message: plural(row.discarded, {
                                one: '# left out',
                                other: '# left out',
                              }),
                            })}
                          </span>
                        )}
                      </td>
                      <td
                        className={
                          mayCorrect && row.correctable
                            ? `${CELL} desk:text-right`
                            : 'hidden px-3 desk:table-cell'
                        }
                      >
                        {mayCorrect && row.correctable && (
                          <Button
                            aria-label={t`Correct ${name}`}
                            onPress={() => setCorrecting(row)}
                          >
                            <Trans>Correct</Trans>
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </>
      )}
      <ConfirmDialog
        title={t`Correct the density of ${correctingName}?`}
        isOpen={correcting !== null}
        onClose={() => setCorrecting(null)}
        confirmLabel={t`Correct`}
        tone="brass"
        onConfirm={() => (correcting === null ? Promise.resolve(null) : correct(correcting))}
      >
        <Trans>
          Spoolman gets {correctingTo} g/cm³ instead of {correctingFrom}. Grams already counted
          stay; what printers use from now on is counted with the new density.
        </Trans>
      </ConfirmDialog>
    </>
  );
}
