import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { colourGroups, type LotFilament, lotColourKey } from '@plastic-barrel/core';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useId, useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { Select } from '../../ui/Select.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { LotColours } from './PartDetail.tsx';
import {
  namedColoursQuery,
  ORDERS_KEY,
  type Order,
  type Part,
  STOCK_KEY,
  type StockLot,
} from './queries.ts';

const MAX = 1_000_000;
const UNKNOWN = 'unknown';

/** One lot a person can count: the free parts of a colour or one batch's parts of a colour. */
interface Place {
  key: string;
  /** Null for the free parts. */
  batchId: string | null;
  filaments: Record<string, LotFilament>;
  now: number;
}

/** A colour of the part on hand: its free parts first, then the batches that hold it. */
interface ColourPlaces {
  filaments: Record<string, LotFilament>;
  places: Place[];
}

function colourPlaces(lots: StockLot[]): ColourPlaces[] {
  return colourGroups(lots).map((group) => {
    const free = group.lots.filter((lot) => lot.batchId === null);
    const colour = lotColourKey(group.filaments);
    return {
      filaments: group.filaments,
      places: [
        {
          key: `${colour} free`,
          batchId: null,
          filaments: free[0]?.filaments ?? group.filaments,
          now: free.reduce((sum, lot) => sum + lot.count, 0),
        },
        ...group.lots
          .filter((lot) => lot.batchId !== null)
          .map((lot) => ({
            key: `${colour} ${lot.batchId}`,
            batchId: lot.batchId,
            filaments: lot.filaments,
            now: lot.count,
          })),
      ],
    };
  });
}

/**
 * Setting a part to what a person counted (F198), by place: the free parts lying loose first, then
 * the box of each batch that holds the part, per colour when the part is on hand in several. Only
 * the lines a person changed are saved, each moving only its own lot, so counting the free parts
 * leaves what batches hold alone. The total is shown, not asked. The note is optional. Before
 * saving, the dialog says which open batches will take free parts (spec 3.3), so the person can put
 * them in those boxes, and how many stay free.
 */
export function SetCountDialog({
  part,
  lots,
  orders,
  onClose,
}: {
  part: Part;
  /** The part's lots in the stock page's order: free first, then batches as they opened. */
  lots: StockLot[];
  /** The orders and their batches, to name batches; undefined while they load. */
  orders: Order[] | undefined;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const colours = colourPlaces(lots);
  const perColour = colours.length > 1;
  const named = useQuery({ ...namedColoursQuery(api), enabled: colours.length === 0 });
  // Only the numbers a person typed; a line left alone follows the stock as it changes.
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [colour, setColour] = useState(UNKNOWN);
  const [note, setNote] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = part.name;

  // A part with nothing on hand has one place: its free parts, in the colour chosen below.
  const places: Place[] =
    colours.length === 0
      ? [
          {
            key: 'new',
            batchId: null,
            filaments:
              colour === UNKNOWN
                ? {}
                : Object.fromEntries(
                    part.roles.map((role) => [role.id, { kind: 'named', namedColourId: colour }]),
                  ),
            now: 0,
          },
        ]
      : colours.flatMap((c) => c.places);
  const countOf = (place: Place) => counts[place.key] ?? place.now;
  const total = places.reduce((sum, place) => sum + countOf(place), 0);
  const setCount = (key: string) => (next: number) =>
    setCounts((before) => ({ ...before, [key]: next }));
  const changed = places.filter((place) => countOf(place) !== place.now);
  const counted = changed.map((place) => ({
    batchId: place.batchId,
    filaments: place.filaments,
    count: countOf(place),
  }));

  // Where free parts go once saved: open batches that still need the part take them.
  const preview = useQuery({
    queryKey: ['stock-count-preview', part.id, counted],
    queryFn: async () => {
      const { data } = await api.POST('/api/stock/parts/{id}/count/preview', {
        params: { path: { id: part.id } },
        body: { lots: counted },
      });
      return data?.takes ?? [];
    },
    enabled: counted.length > 0,
    placeholderData: keepPreviousData,
  });
  const takes = counted.length === 0 ? [] : (preview.data ?? []);

  const batchOf = (batchId: string) => {
    for (const order of orders ?? []) {
      const batch = order.batches.find((candidate) => candidate.id === batchId);
      if (batch !== undefined) return { number: batch.number, name: order.name };
    }
    return undefined;
  };
  const boxName = (batchId: string): string => {
    const found = batchOf(batchId);
    if (found === undefined) return t`A batch box`;
    const { number, name } = found;
    return t`Batch ${number} box, ${name}`;
  };
  const batchTitle = (orderId: string, number: number): string => {
    const name = orders?.find((order) => order.id === orderId)?.name;
    return name === undefined ? t`A batch` : t`Batch ${number} of “${name}”`;
  };

  /** The takes of one colour (all of them for null) and what stays free of it. */
  const going = (colourKey: string | null, freeCount: number) => {
    const mine = takes.filter(
      (take) => colourKey === null || lotColourKey(take.filaments) === colourKey,
    );
    if (mine.length === 0) return null;
    const left = Math.max(0, freeCount - mine.reduce((sum, take) => sum + take.count, 0));
    return (
      <Going
        lines={[
          ...mine.map((take) => {
            const batch = batchTitle(take.orderId, take.batchNumber);
            return t({
              message: plural(take.count, {
                one: `${batch} takes # of these: put it in its box.`,
                other: `${batch} takes # of these: put them in its box.`,
              }),
            });
          }),
          t({
            message: plural(left, {
              0: 'None stay free.',
              one: '# stays free.',
              other: '# stay free.',
            }),
          }),
        ]}
      />
    );
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (changed.length === 0) {
      onClose();
      return;
    }
    setPending(true);
    setError(null);
    const trimmed = note.trim();
    try {
      const { data, error: failure } = await api.PUT('/api/stock/parts/{id}/count', {
        params: { path: { id: part.id } },
        body: {
          lots: counted,
          ...(trimmed === '' ? {} : { note: trimmed }),
        },
      });
      if (data === undefined) {
        setError(errorMessage(failure) ?? t`The count was not saved.`);
        return;
      }
      void queryClient.invalidateQueries({ queryKey: STOCK_KEY });
      void queryClient.invalidateQueries({ queryKey: ORDERS_KEY });
      onClose();
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  const row = (place: Place, label: string, first: boolean) => (
    <div key={place.key} className="flex items-center justify-between gap-4">
      <span aria-hidden="true" className="min-w-0">
        {label}
      </span>
      <NumberField
        label={label}
        labelHidden
        minValue={0}
        maxValue={MAX}
        value={countOf(place)}
        onChange={setCount(place.key)}
        incrementLabel={t`One more`}
        decrementLabel={t`One less`}
        autoFocus={first}
      />
    </div>
  );
  const batchRows = (batches: Place[]) =>
    batches.map((place) => row(place, boxName(place.batchId ?? ''), false));
  const [main] = places;

  return (
    <Modal
      title={t`Set count: ${name}`}
      isOpen
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <form noValidate onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
        {perColour ? (
          <div className="flex flex-col gap-4">
            <p className="m-0 font-medium text-label">
              <Trans>How many free ones do you have?</Trans>
            </p>
            {colours.map((c, index) => {
              const [free, ...batches] = c.places;
              return (
                <fieldset key={free?.key ?? index} className="m-0 flex flex-col gap-3 border-0 p-0">
                  <legend className="mb-3 p-0">
                    <LotColours part={part} lot={c} />
                  </legend>
                  {free !== undefined && row(free, t`Free`, index === 0)}
                  {batchRows(batches)}
                  {free !== undefined && going(lotColourKey(c.filaments), countOf(free))}
                </fieldset>
              );
            })}
          </div>
        ) : (
          main !== undefined && (
            <>
              <NumberField
                label={t`How many free ones do you have?`}
                minValue={0}
                maxValue={MAX}
                value={countOf(main)}
                onChange={setCount(main.key)}
                incrementLabel={t`One more`}
                decrementLabel={t`One less`}
                autoFocus
              />
              {places.length > 1 && (
                <fieldset className="m-0 flex flex-col gap-3 border-0 p-0">
                  <legend className="mb-3 p-0 text-meta text-muted">
                    <Trans>In batch boxes, if you counted them too</Trans>
                  </legend>
                  {batchRows(places.slice(1))}
                </fieldset>
              )}
              {going(null, countOf(main))}
            </>
          )
        )}
        {colours.length === 0 && total > 0 && (
          <Select
            label={t`Colour`}
            layout="stacked"
            options={[
              { id: UNKNOWN, label: t`Not known` },
              ...(named.data ?? []).map((entry) => ({ id: entry.id, label: entry.name })),
            ]}
            value={colour}
            onChange={setColour}
          />
        )}
        {places.length > 1 && <p className="m-0 font-medium">{t`In all: ${total}`}</p>}
        <TextField
          label={t`Note`}
          value={note}
          onChange={setNote}
          labelSize="small"
          description={t`Optional. It goes into the history.`}
        />
        {error !== null && <Alert tone="error">{error}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="quiet" onPress={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" variant="brass" isPending={pending}>
            <Trans>Save count</Trans>
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** Where the loose parts go once saved, one line each. */
function Going({ lines }: { lines: string[] }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1" aria-live="polite">
      <p id={id} className="m-0 text-meta text-muted">
        <Trans>Where the free ones go</Trans>
      </p>
      <ul aria-labelledby={id} className="m-0 flex list-none flex-col gap-1 p-0">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  );
}
