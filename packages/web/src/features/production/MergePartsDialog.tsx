import { Merge } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { pairColours } from '@plastic-barrel/core';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { type ReactNode, useState } from 'react';
import { type Api, errorMessage, useApi } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { ChoiceCards } from '../../ui/ChoiceCards.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { Select } from '../../ui/Select.tsx';
import { useQueueName } from '../queues/queueText.ts';
import { PartThumb, SearchBox } from './bits.tsx';
import { PARTS_KEY, type Part, partsQuery, productsQuery } from './queries.ts';

/** How many names a line of what changes lists before it only counts the rest. */
const NAMES = 5;

interface Source {
  partId: string;
  colours?: Record<string, string>;
}

const askPreview = (api: Api, partId: string, from: Source[]) =>
  api.POST('/api/parts/{id}/merge/preview', { params: { path: { id: partId } }, body: { from } });
type Preview = NonNullable<Awaited<ReturnType<typeof askPreview>>['data']>;
type Obstacle = Preview['obstacles'][number];

/**
 * Merging parts that are the same thing (merging parts spec 1): which ones, which of them stays,
 * which colour is which, then what changes and what is in the way.
 */
export function MergePartsDialog({ part, onClose }: { part: Part; onClose: () => void }) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const parts = useQuery(partsQuery(api)).data ?? [];
  const products = useQuery(productsQuery(api)).data ?? [];
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [stayId, setStayId] = useState(part.id);
  /** The colours a person paired otherwise, by the part that stays and the one merged into it. */
  const [said, setSaid] = useState<Record<string, Record<string, string>>>({});

  const picked = parts.filter((one) => chosen.includes(one.id));
  const all = [part, ...picked];
  const stays = all.find((one) => one.id === stayId) ?? part;
  const others = all.filter((one) => one.id !== stays.id);
  const pairsOf = (from: Part): Record<string, string> | null => {
    const usual = pairColours(from.roles, stays.roles);
    return usual === null ? null : (said[`${stays.id} ${from.id}`] ?? Object.fromEntries(usual));
  };
  const sources = others.map((from): Source => {
    const colours = from.roles.length > 1 ? pairsOf(from) : null;
    return { partId: from.id, ...(colours === null ? {} : { colours }) };
  });
  const preview = useQuery({
    queryKey: [...PARTS_KEY, stays.id, 'merge', sources],
    enabled: picked.length > 0,
    placeholderData: keepPreviousData,
    // The farm goes on while the dialog is open, so an answer from before is not shown again.
    gcTime: 0,
    retry: false,
    queryFn: async () => {
      const { data, error } = await askPreview(api, stays.id, sources);
      if (data === undefined) throw new Error(errorMessage(error) ?? 'preview');
      return data;
    },
  });
  const known = picked.length > 0 && !preview.isPlaceholderData ? preview.data : undefined;

  const productsOf = (one: Part) =>
    products
      .filter((product) => product.lines.some((line) => line.partId === one.id))
      .map((product) => product.name)
      .join(', ');
  const usedIn = (one: Part) => {
    const names = productsOf(one);
    return names === '' ? t`in no product` : t`in ${names}`;
  };

  /** Gives a colour its pair; the colour that had it takes the one this colour leaves. */
  function pair(from: Part, roleId: string, targetId: string) {
    const pairs = pairsOf(from) ?? {};
    const swapped = Object.fromEntries(
      Object.entries(pairs).map(([id, target]) => [
        id,
        id === roleId ? targetId : target === targetId ? (pairs[roleId] ?? target) : target,
      ]),
    );
    setSaid((before) => ({ ...before, [`${stays.id} ${from.id}`]: swapped }));
  }

  async function merge(): Promise<string | null> {
    const { data, error } = await api.POST('/api/parts/{id}/merge', {
      params: { path: { id: stays.id } },
      body: { from: sources },
    });
    if (data === undefined) {
      void preview.refetch();
      return errorMessage(error) ?? t`The parts were not merged.`;
    }
    const gone = new Set(others.map((one) => one.id));
    if (gone.has(part.id)) {
      await navigate({ to: '/parts/$partId', params: { partId: data.id }, replace: true });
    }
    queryClient.setQueryData<Part[]>(PARTS_KEY, (list) =>
      list?.filter((one) => !gone.has(one.id)).map((one) => (one.id === data.id ? data : one)),
    );
    // Products, plates, orders, queues and prints named the merged parts.
    void queryClient.invalidateQueries();
    return null;
  }

  return (
    <ConfirmDialog
      isOpen
      title={t`Merge with another part`}
      confirmLabel={t({ message: 'Merge', context: 'confirm parts' })}
      confirmIcon={Merge}
      isConfirmDisabled={known === undefined || known.obstacles.length > 0}
      onClose={onClose}
      onConfirm={merge}
    >
      <div className="flex flex-col gap-4 text-text">
        <PartPicker
          parts={parts.filter((one) => one.id !== part.id && !one.archived)}
          chosen={chosen}
          usedIn={usedIn}
          onChange={(ids) => {
            setChosen(ids);
            if (stayId !== part.id && !ids.includes(stayId)) setStayId(part.id);
          }}
        />
        {picked.length > 0 && (
          <ChoiceCards
            label={t`Which one stays`}
            description={t`Its name and picture stay.`}
            value={stays.id}
            onChange={setStayId}
            options={all.map((one) => ({
              id: one.id,
              label: one.name,
              description: usedIn(one),
              example: <PartThumb imageId={one.imageId} />,
            }))}
          />
        )}
        {others.map((from) => {
          const pairs = from.roles.length > 1 && picked.length > 0 ? pairsOf(from) : null;
          if (pairs === null) return null;
          const name = from.name;
          return (
            <fieldset key={from.id} className="m-0 flex flex-col gap-3 border-0 p-0">
              <legend className="mb-2 p-0 font-semibold text-text">{t`Colours of ${name}`}</legend>
              {from.roles.map((role) => (
                <Select
                  key={role.id}
                  layout="stacked"
                  label={role.name}
                  options={stays.roles.map(({ id, name: label }) => ({ id, label }))}
                  value={pairs[role.id] ?? ''}
                  onChange={(target) => pair(from, role.id, target)}
                />
              ))}
            </fieldset>
          );
        })}
        {picked.length > 0 &&
          (known === undefined ? (
            <p className="m-0" role={preview.isError ? 'alert' : 'status'}>
              {preview.isError ? (
                <Trans>Could not count what would change. Close this and try again.</Trans>
              ) : (
                <Trans>Counting what would change…</Trans>
              )}
            </p>
          ) : known.obstacles.length > 0 ? (
            <Obstacles obstacles={known.obstacles} parts={all} stays={stays} />
          ) : (
            <Changes preview={known} stays={stays} others={others} />
          ))}
      </div>
    </ConfirmDialog>
  );
}

/** The other parts of the farm to pick from; those picked stay in the list whatever is searched. */
function PartPicker({
  parts,
  chosen,
  usedIn,
  onChange,
}: {
  parts: readonly Part[];
  chosen: readonly string[];
  usedIn: (part: Part) => string;
  onChange: (ids: readonly string[]) => void;
}) {
  const { t } = useLingui();
  const [search, setSearch] = useState('');
  const needle = search.trim().toLocaleLowerCase();
  const listed = parts.filter(
    (part) =>
      chosen.includes(part.id) ||
      [part.name, ...part.mergedNames, usedIn(part)].some((text) =>
        text.toLocaleLowerCase().includes(needle),
      ),
  );
  if (parts.length === 0) {
    return (
      <p className="m-0">
        <Trans>There is no other part to merge with.</Trans>
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <p className="m-0">
        <Trans>Pick the parts that are the same thing as this one.</Trans>
      </p>
      <SearchBox label={t`Search by part or product`} value={search} onChange={setSearch} />
      {listed.length === 0 ? (
        <p className="m-0" role="status">
          <Trans>No part matches the search.</Trans>
        </p>
      ) : (
        <ul className="m-0 flex max-h-60 list-none flex-col divide-y divide-rule overflow-y-auto border-rule border-y p-0">
          {listed.map((part) => (
            <li key={part.id}>
              <Checkbox
                className="w-full py-1.5"
                isSelected={chosen.includes(part.id)}
                onChange={(on) =>
                  onChange(on ? [...chosen, part.id] : chosen.filter((id) => id !== part.id))
                }
              >
                <PartThumb imageId={part.imageId} />
                <span className="flex min-w-0 flex-col">
                  <span className="break-words font-medium text-text">{part.name}</span>
                  <span className="break-words text-meta text-muted">{usedIn(part)}</span>
                </span>
              </Checkbox>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const HEAD = 'm-0 font-semibold text-body text-text';

/** What the merge changes, in numbers and names, and that it is for good. */
function Changes({
  preview,
  stays,
  others,
}: {
  preview: Preview;
  stays: Part;
  others: readonly Part[];
}) {
  const { t, i18n } = useLingui();
  const list = (names: string[]) =>
    new Intl.ListFormat(i18n.locale, { type: 'conjunction' }).format(names);
  const listed = (names: string[]) => {
    const rest = names.length - NAMES;
    return rest <= 0 ? list(names) : list([...names.slice(0, NAMES), t`${rest} more`]);
  };
  const { products, plates, orders, closedOrders, rows, prints, running } = preview;
  const stayName = stays.name;
  const goneNames = list(others.map((one) => one.name));
  const completed = orders.filter((order) => order.completes).map((order) => order.name);
  const completedNames = listed(completed);
  const lines: ReactNode[] = [];
  const line = (key: string, text: string) => lines.push(<li key={key}>{text}</li>);
  if (products.length > 0) {
    const names = listed(
      products.map(({ name, quantity }) =>
        quantity === null ? name : t`${name} (now ${quantity} of it)`,
      ),
    );
    line('products', t`Products: ${names}`);
  }
  if (plates.length > 0) {
    const names = listed(plates.map(({ name }) => name));
    line('plates', t`Plates: ${names}`);
  }
  if (orders.length > 0) {
    const names = listed(orders.map(({ name }) => name));
    line('orders', t`Orders in work: ${names}`);
  }
  if (completed.length > 0) {
    line('completed', t`Done at once, as the parts of both count together: ${completedNames}`);
  }
  if (closedOrders > 0) {
    line(
      'closed',
      t({ message: plural(closedOrders, { one: '# closed order', other: '# closed orders' }) }),
    );
  }
  if (rows > 0) {
    line('rows', t({ message: plural(rows, { one: '# queue row', other: '# queue rows' }) }));
  }
  if (prints > 0) {
    line('prints', t({ message: plural(prints, { one: '# print', other: '# prints' }) }));
  }
  if (running > 0) {
    line(
      'running',
      t({
        message: plural(running, {
          one: '# of them prints now and goes on',
          other: '# of them print now and go on',
        }),
      }),
    );
  }
  if (preview.pauses) line('pauses', t`${stayName} will be paused, as the merged part is`);
  return (
    <section className="flex flex-col gap-2" aria-label={t`What changes`}>
      <h3 className={HEAD}>
        <Trans>What changes</Trans>
      </h3>
      {lines.length === 0 ? (
        <p className="m-0">
          <Trans>Nothing uses the merged part yet.</Trans>
        </p>
      ) : (
        <ul className="m-0 flex list-disc flex-col gap-1 break-words pl-5">{lines}</ul>
      )}
      <Alert tone="warning">
        <Trans>
          {goneNames} will be gone and {stayName} takes its place everywhere. This cannot be undone.
        </Trans>
      </Alert>
    </section>
  );
}

/** Where the farm tells the parts apart, so they cannot be merged yet. */
function Obstacles({
  obstacles,
  parts,
  stays,
}: {
  obstacles: readonly Obstacle[];
  parts: readonly Part[];
  stays: Part;
}) {
  const { t } = useLingui();
  const queueName = useQueueName();
  const stayName = stays.name;
  const text = (obstacle: Obstacle): ReactNode => {
    const partName = parts.find((one) => one.id === obstacle.partId)?.name ?? '';
    switch (obstacle.kind) {
      case 'colour_count':
        return t`${partName} and ${stayName} have different numbers of colours`;
      case 'order':
        return (
          <Link to="/orders/$orderId" params={{ orderId: obstacle.orderId }}>
            {t`Order ${obstacle.name}`}
          </Link>
        );
      case 'row': {
        const queue = queueName(obstacle);
        const owner = obstacle.owner;
        return t`Queue ${queue}, ${owner}`;
      }
      case 'plate': {
        const { name, version } = obstacle;
        return (
          <Link to="/plates/$plateId" params={{ plateId: obstacle.plateId }}>
            {t`Plate ${name}, version ${version}`}
          </Link>
        );
      }
    }
  };
  const byColour = obstacles.some((obstacle) => obstacle.kind !== 'colour_count');
  return (
    <Alert tone="error">
      <p className="m-0">
        {byColour ? (
          <Trans>
            These parts cannot be merged yet: they are printed in different colours here. Make the
            colours the same or finish the work, and delete a plate version you no longer need.
          </Trans>
        ) : (
          <Trans>These parts cannot be merged.</Trans>
        )}
      </p>
      <ul className="m-0 mt-2 flex list-disc flex-col gap-1 break-words pl-5">
        {obstacles.map((obstacle) => (
          <li key={JSON.stringify(obstacle)}>{text(obstacle)}</li>
        ))}
      </ul>
    </Alert>
  );
}
