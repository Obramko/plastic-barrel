import { Add, ChevronRight } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useApi } from '../../app/api.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { can, useMe } from '../../app/session.ts';
import { useStockFeature } from '../../app/settings.ts';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { Chip, LoadState, PartThumb, ROW, SearchBox, TH } from './bits.tsx';
import { CreatePartDialog } from './CreatePartDialog.tsx';
import { partsQuery, productsQuery, stockQuery } from './queries.ts';

/**
 * The parts list (spec 2.1): each part with its colours, free and held stock and the products it goes
 * into. With the stock feature off the stock columns are gone.
 */
export function PartsView() {
  const { t } = useLingui();
  const api = useApi();
  const me = useMe().data;
  const manage = me != null && can(me, 'catalog.manage');
  const stockOn = useStockFeature();
  const parts = useQuery(partsQuery(api));
  const products = useQuery(productsQuery(api));
  const stock = useQuery({
    ...stockQuery(api),
    enabled: stockOn && me != null && can(me, 'stock.view'),
  });
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [archived, setArchived] = useState(false);
  const [adding, setAdding] = useState(false);

  const needle = search.trim().toLocaleLowerCase();
  const listed = (parts.data ?? []).filter(
    (part) =>
      part.archived === archived &&
      (needle === '' || part.name.toLocaleLowerCase().includes(needle)),
  );
  const active = (parts.data ?? []).filter((part) => !part.archived).length;

  return (
    <>
      <PageHeader
        title={t`Parts`}
        summary={
          parts.data !== undefined && (
            <span>{t({ message: plural(active, { one: '# part', other: '# parts' }) })}</span>
          )
        }
        actions={
          manage && (
            <Button variant="brass" onPress={() => setAdding(true)}>
              <Add size={16} aria-hidden="true" />
              <Trans>Add part</Trans>
            </Button>
          )
        }
      />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <SearchBox
          label={t`Search parts`}
          value={search}
          onChange={setSearch}
          className="w-full max-w-80"
        />
        <Checkbox isSelected={archived} onChange={setArchived}>
          <Trans>Show archived</Trans>
        </Checkbox>
      </div>
      {parts.data === undefined ? (
        <LoadState failed={parts.isError}>
          <Trans>Loading the parts…</Trans>
        </LoadState>
      ) : listed.length === 0 ? (
        <p className="m-0 max-w-prose text-muted">
          {needle !== '' ? (
            <Trans>No part matches the search.</Trans>
          ) : archived ? (
            <Trans>No part is archived.</Trans>
          ) : manage ? (
            <Trans>
              No parts yet. Add the first one: a part is one printed piece, like a wand handle.
            </Trans>
          ) : (
            <Trans>No parts yet.</Trans>
          )}
        </p>
      ) : (
        <table className="w-full border-collapse">
          <thead>
            <tr>
              <th className={TH}>
                <Trans>Part</Trans>
              </th>
              {stockOn && (
                <>
                  <th className={`${TH} text-right`}>
                    <Trans>Free in stock</Trans>
                  </th>
                  <th className={`${TH} text-right`}>
                    <Trans>Held by batches</Trans>
                  </th>
                </>
              )}
              <th className={`${TH} hidden sm:table-cell`}>
                <Trans>Used in</Trans>
              </th>
            </tr>
          </thead>
          <tbody>
            {listed.map((part) => {
              const counts = stock.data?.find((row) => row.partId === part.id);
              const usedIn = (products.data ?? []).filter((product) =>
                product.lines.some((line) => line.partId === part.id),
              );
              return (
                <tr key={part.id} className={ROW}>
                  <td className="px-3 py-2">
                    <Link
                      to="/parts/$partId"
                      params={{ partId: part.id }}
                      className="flex min-h-11 items-center gap-3 text-text no-underline hover:text-brass-hi"
                    >
                      <PartThumb imageId={part.imageId} />
                      <span className="flex min-w-0 flex-col gap-1">
                        <span className="font-medium">{part.name}</span>
                        {part.roles.length > 1 && (
                          <span className="flex flex-wrap gap-1">
                            {part.roles.map((colour) => (
                              <Chip key={colour.id}>{colour.name}</Chip>
                            ))}
                          </span>
                        )}
                      </span>
                    </Link>
                  </td>
                  {stockOn && (
                    <>
                      <td className="mono px-3 py-2 text-right">{counts?.free ?? 0}</td>
                      <td className="mono px-3 py-2 text-right">{counts?.reserved ?? 0}</td>
                    </>
                  )}
                  <td className="hidden px-3 py-2 sm:table-cell">
                    <span className="flex items-center justify-between gap-3">
                      <span className="flex flex-wrap gap-1">
                        {usedIn.map((product) => (
                          <Chip key={product.id}>{product.name}</Chip>
                        ))}
                      </span>
                      <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-muted" />
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <CreatePartDialog
        title={t`Add part`}
        submitLabel={t`Add part`}
        isOpen={adding}
        onClose={() => setAdding(false)}
        onCreated={(part) => {
          void navigate({ to: '/parts/$partId', params: { partId: part.id } });
          return null;
        }}
      />
    </>
  );
}
