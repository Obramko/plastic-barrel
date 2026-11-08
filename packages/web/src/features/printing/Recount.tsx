import { MisuseOutline } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Section } from '../../ui/Section.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { Swatch } from '../production/bits.tsx';
import { ORDERS_KEY, partsQuery, STOCK_KEY } from '../production/queries.ts';
import { useFilamentLook } from './filamentSets.ts';
import {
  DETAILS_COUNT_KEY,
  DETAILS_KEY,
  PRINT_RUNS_KEY,
  type PrintRun,
  type RecountAnswer,
  type RecountBody,
  Refused,
  recountRuns,
} from './queries.ts';
import { landedParts } from './RejectsDialog.tsx';

/** How long typing rests before the preview asks the server what each print would get. */
const PREVIEW_DELAY_MS = 350;
type Mode = 'rejected' | 'good';

/** What a person typed for one part and filament: which count it is, and the digits; empty is no rejects. */
interface Entry {
  mode: Mode;
  text: string;
}

const EMPTY: Entry = { mode: 'rejected', text: '' };

/** The number typed, or null for an empty field. */
function countOf(entry: Entry): number | null {
  return entry.text === '' ? null : Number(entry.text);
}

type CountedRow = RecountBody['rows'][number];

function keyOf(row: { partId: string; filamentKey: string }): string {
  return JSON.stringify([row.partId, row.filamentKey]);
}

/** The value after `ms` of no change. */
function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/** The rejected and good parts a row's number means, out of what was printed. */
function split(entry: Entry | undefined, printed: number): { rejected: number; good: number } {
  const value = entry === undefined ? null : countOf(entry);
  if (value === null) return { rejected: 0, good: printed };
  return entry?.mode === 'good'
    ? { rejected: printed - value, good: value }
    : { rejected: value, good: printed - value };
}

/** How many parts were counted good, in the plural a person reads: "1 good", "15 good". */
function useGoodText(): (count: number) => string {
  const { t } = useLingui();
  return (count) => t({ message: plural(count, { one: '# good', other: '# good' }) });
}

/** Names the row a server refusal is about, from its own words ("Row for part … (filament …): …"). */
function refusedRow(error: unknown, rows: readonly { partId: string; filamentKey: string }[]) {
  if (!(error instanceof Refused)) return null;
  return (
    rows.find((row) =>
      error.message.includes(`part ${row.partId} (filament ${row.filamentKey})`),
    ) ?? null
  );
}

/** A row of the recount: the part and its filaments, what the pile printed, one number, the result. */
function CountRow({
  name,
  filament,
  printed,
  entry,
  problem,
  onChange,
}: {
  name: string;
  filament: { label: string; hexes: string[] };
  printed: number;
  entry: Entry;
  problem: string | null;
  onChange: (entry: Entry) => void;
}) {
  const { t } = useLingui();
  const goodText = useGoodText();
  const { rejected, good } = split(entry, printed);
  const label = filament.label === '' ? name : `${name}, ${filament.label}`;
  const rowName = t`Count of ${label}`;
  const goodWords = goodText(good);
  const result =
    problem !== null
      ? null
      : countOf(entry) === null
        ? t`no rejects, ${goodWords}`
        : t`${rejected} rejected, ${goodWords}`;
  return (
    <fieldset
      aria-label={label}
      className="m-0 grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 border-rule border-b py-3 @3xl:grid-cols-[minmax(0,1.6fr)_5rem_20rem_minmax(0,1fr)]"
    >
      <div className="col-span-2 flex min-w-0 items-center gap-2 @3xl:col-span-1">
        {filament.hexes.length > 0 && <Swatch hexes={filament.hexes} className="size-3.5" />}
        <span className="[overflow-wrap:anywhere] font-medium">
          {name}
          {filament.label !== '' && (
            <span className="font-normal text-muted">, {filament.label}</span>
          )}
        </span>
      </div>
      <span className="mono col-start-1 text-muted @3xl:col-start-auto @3xl:text-text">
        <span className="text-meta @3xl:hidden">
          <Trans>Printed</Trans>{' '}
        </span>
        {printed}
      </span>
      <div className="col-span-2 flex flex-nowrap items-center gap-2 @3xl:col-span-1">
        <SegmentedControl<Mode>
          label={rowName}
          labelHidden
          options={[
            { id: 'rejected', label: t({ context: 'recount count', message: 'Rejected' }) },
            { id: 'good', label: t`Good` },
          ]}
          value={entry.mode}
          onChange={(mode) => onChange({ ...entry, mode })}
        />
        <div className="w-24 shrink-0">
          <TextField
            label={t`Number for ${label}`}
            labelHidden
            inputMode="numeric"
            placeholder={t`none`}
            value={entry.text}
            isInvalid={problem !== null}
            onChange={(text) => {
              // Digits only; anything else is not a count and the field keeps what it had.
              if (/^\d{0,6}$/.test(text)) onChange({ ...entry, text });
            }}
          />
        </div>
      </div>
      <div className="col-span-2 min-w-0 text-muted @3xl:col-span-1">
        {result !== null && <span>{result}</span>}
      </div>
      {problem !== null && (
        <p className="col-span-2 m-0 text-meta @3xl:col-span-4" role="alert">
          <StatusMark icon={MisuseOutline} tone="text-err" truncate={false} label={problem} />
        </p>
      )}
    </fieldset>
  );
}

/** What each ticked print would get, once the numbers agree. */
function Gets({
  runs,
  spread,
  pending,
}: {
  runs: PrintRun[];
  spread: RecountAnswer['spread'];
  pending: boolean;
}) {
  const { t } = useLingui();
  const dates = useDates();
  return (
    <table
      aria-label={t`What each print gets`}
      aria-busy={pending}
      className={`w-full border-collapse text-left ${pending ? 'opacity-60' : ''}`}
    >
      <thead>
        <tr className="border-rule border-b text-meta text-muted">
          <th scope="col" className="py-2 pr-4 font-medium">
            <Trans context="a print in a table">Print</Trans>
          </th>
          <th scope="col" className="hidden py-2 pr-4 font-medium desk:table-cell">
            <Trans>Plate</Trans>
          </th>
          <th scope="col" className="py-2 pl-2 text-right font-medium">
            <Trans>Gives</Trans>
          </th>
          <th scope="col" className="py-2 pl-2 text-right font-medium">
            <Trans context="what a print gets">Rejected</Trans>
          </th>
          <th scope="col" className="py-2 pl-2 text-right font-medium">
            <Trans>Good</Trans>
          </th>
        </tr>
      </thead>
      <tbody>
        {runs.map((run) => {
          const gives = landedParts(run).reduce((sum, [, count]) => sum + count, 0);
          const rejected = Object.values(spread[run.id] ?? {}).reduce(
            (sum, count) => sum + count,
            0,
          );
          const printer = run.printerName;
          const plate = run.plate?.name ?? '';
          const when = dates.format(new Date(run.createdAt), {
            day: 'numeric',
            month: 'short',
            hour: '2-digit',
            minute: '2-digit',
            hourCycle: 'h23',
          });
          return (
            <tr key={run.id} className="border-rule border-b">
              <td className="py-2 pr-4">
                <span className="font-medium">{printer}</span>{' '}
                <span className="mono text-meta text-muted">{when}</span>
                <span className="block text-muted desk:hidden">{plate}</span>
              </td>
              <td className="hidden py-2 pr-4 text-muted desk:table-cell">{plate}</td>
              <td className="mono py-2 pl-2 text-right">{gives}</td>
              <td className="mono py-2 pl-2 text-right font-semibold">{rejected}</td>
              <td className="mono py-2 pl-2 text-right text-muted">{gives - rejected}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/**
 * The recount of the Needs details page (M2c spec 4.3): the person counted a pile of the ticked
 * prints' parts and enters one number per part and filament, the rejected or the good ones; the
 * server spreads them over the prints, and the table under the rows follows the typing. An empty
 * row means no rejects. The request always lists every row of the pile, an unfilled one as no
 * rejects, since a row left out would wipe the numbers a recovered print came with.
 */
export function Recount({ runs }: { runs: PrintRun[] }) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const runIds = runs.map((run) => run.id).sort();
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<unknown>(null);
  const runsKey = runIds.join(',');
  // Another set of prints is another recount: what a save was refused for no longer applies.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the ticked prints change
  useEffect(() => setSaveError(null), [runsKey]);

  // The pile: what the ticked prints made, by part and filament set, and what each gets of nothing.
  const pile = useQuery({
    queryKey: [...PRINT_RUNS_KEY, 'recount', 'pile', runIds],
    queryFn: () => recountRuns(api, { runIds, rows: [], preview: true }),
    enabled: runIds.length > 0 && !saving,
  });
  const pileRows = pile.data?.rows ?? [];
  const look = useFilamentLook(pileRows.map((row) => row.filamentKey));
  const parts = useQuery(partsQuery(api)).data ?? [];
  const names = new Map(parts.map((part) => [part.id, part.name]));
  for (const run of runs) for (const line of run.allocation) names.set(line.partId, line.partName);

  const named = (partId: string) => names.get(partId) ?? '';
  const ordered = [...pileRows].sort(
    (a, b) =>
      named(a.partId).localeCompare(named(b.partId)) ||
      look(a.partId, a.filamentKey).label.localeCompare(look(b.partId, b.filamentKey).label),
  );
  const counted = ordered.map((row) => {
    const entry = entries[keyOf(row)] ?? EMPTY;
    const value = countOf(entry);
    const { printed } = row;
    const tooMany =
      value !== null && value > printed
        ? t`${value} is more than the ticked prints made: ${printed}. Check the count, or tick a print that is missing.`
        : null;
    const body: CountedRow =
      value === null
        ? { partId: row.partId, filamentKey: row.filamentKey, rejected: 0 }
        : entry.mode === 'good'
          ? { partId: row.partId, filamentKey: row.filamentKey, good: value }
          : { partId: row.partId, filamentKey: row.filamentKey, rejected: value };
    return { row, entry, tooMany, body };
  });
  const anyFilled = counted.some(({ entry }) => countOf(entry) !== null);
  const tooMany = counted.some(({ tooMany: refused }) => refused !== null);
  const request = JSON.stringify({ runIds, rows: counted.map(({ body }) => body) });
  const settled = useDebounced(request, PREVIEW_DELAY_MS);
  const typing = settled !== request;
  const preview = useQuery({
    queryKey: [...PRINT_RUNS_KEY, 'recount', 'preview', settled],
    queryFn: () =>
      recountRuns(api, { ...(JSON.parse(settled) as Omit<RecountBody, 'preview'>), preview: true }),
    enabled: anyFilled && !tooMany && !typing && !saving && pile.data !== undefined,
    placeholderData: keepPreviousData,
    retry: false,
  });

  const refused = anyFilled && !tooMany ? preview.error : null;
  const refusedHere = refusedRow(refused, pileRows);
  const savedRefusal = refusedRow(saveError, pileRows);
  const refusedOrSaved = refusedHere ?? savedRefusal;
  const rowProblem = (row: { partId: string; filamentKey: string }, local: string | null) => {
    if (local !== null) return local;
    if (refusedOrSaved !== null && keyOf(refusedOrSaved) === keyOf(row)) {
      const error = refusedHere !== null ? refused : saveError;
      return errorMessage({ code: (error as Refused).code }) ?? (error as Refused).message;
    }
    return null;
  };
  const looseProblem = (error: unknown): string | null => {
    if (error === null || error === undefined || refusedRow(error, pileRows) !== null) return null;
    return error instanceof Refused
      ? (errorMessage({ code: error.code, message: error.message }) ??
          t`The server did not take the counts.`)
      : t`Could not reach the server. Try again in a moment.`;
  };

  const shown = anyFilled ? (tooMany || preview.isError ? undefined : preview.data) : pile.data;
  const covers = shown !== undefined && runs.every((run) => shown.spread[run.id] !== undefined);
  const agrees = !tooMany && !(anyFilled && preview.isError);
  const ready =
    pile.isSuccess &&
    runs.length > 0 &&
    agrees &&
    !typing &&
    !saving &&
    savedRefusal === null &&
    (!anyFilled || (preview.isSuccess && !preview.isPlaceholderData));

  async function save() {
    setSaving(true);
    setSaveError(null);
    try {
      await recountRuns(api, {
        runIds,
        rows: counted.map(({ body }) => body),
        preview: false,
      });
      setEntries({});
      // The saved runs lose their mark: wait for the list to say so before saving can be pressed
      // again. The queries about them stay off meanwhile (`saving`), as the server would refuse them.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: DETAILS_KEY }),
        queryClient.invalidateQueries({ queryKey: DETAILS_COUNT_KEY }),
        queryClient.invalidateQueries({ queryKey: STOCK_KEY }),
        queryClient.invalidateQueries({ queryKey: ORDERS_KEY }),
      ]);
    } catch (error) {
      setSaveError(error);
    } finally {
      setSaving(false);
    }
  }

  const count = runs.length;
  const gone = looseProblem(anyFilled && !tooMany ? preview.error : pile.error);
  return (
    <>
      <Section title={t`Recount`}>
        <p className="m-0 max-w-prose text-muted">
          <Trans>
            Count the pile of parts from the ticked prints and enter one number for each part and
            filament: the rejected ones or the good ones, whichever was easier to count. An empty
            row means no rejects.
          </Trans>
        </p>
        {pile.isPending && runs.length > 0 ? (
          <p role="status" className="m-0 text-muted">
            <Trans>Loading the parts…</Trans>
          </p>
        ) : runs.length === 0 ? (
          <p className="m-0 text-muted">
            <Trans>Tick at least one print to count its parts.</Trans>
          </p>
        ) : (
          <div className="@container flex flex-col">
            <div
              aria-hidden="true"
              className="hidden grid-cols-[minmax(0,1.6fr)_5rem_20rem_minmax(0,1fr)] gap-x-4 border-rule border-t border-b py-2 text-meta text-muted @3xl:grid"
            >
              <span>
                <Trans>Part and filament</Trans>
              </span>
              <span>
                <Trans>Printed</Trans>
              </span>
              <span>
                <Trans>What you counted</Trans>
              </span>
              <span>
                <Trans>Result</Trans>
              </span>
            </div>
            {counted.map(({ row, entry, tooMany: local }) => (
              <CountRow
                key={keyOf(row)}
                name={names.get(row.partId) ?? t`A part`}
                filament={look(row.partId, row.filamentKey)}
                printed={row.printed}
                entry={entry}
                problem={rowProblem(row, local)}
                onChange={(next) => {
                  // A refusal of this row, or one about no row, is stale once a number changes.
                  const refusedKey = savedRefusal === null ? null : keyOf(savedRefusal);
                  if (saveError !== null && (refusedKey === null || refusedKey === keyOf(row))) {
                    setSaveError(null);
                  }
                  setEntries((was) => ({ ...was, [keyOf(row)]: next }));
                }}
              />
            ))}
          </div>
        )}
      </Section>
      <Section title={t`What each print gets`}>
        {covers ? (
          <>
            <Gets runs={runs} spread={shown.spread} pending={typing || preview.isFetching} />
            <p className="m-0 max-w-prose text-meta text-muted">
              <Trans>
                Rejects are spread in proportion to what each print gives, rounded down; the rest
                goes to the prints with the largest fraction, the oldest first. You can change a
                print’s numbers later in its history.
              </Trans>
            </p>
          </>
        ) : runs.length > 0 && agrees && (pile.isPending || anyFilled) ? (
          <p role="status" className="m-0 text-muted">
            <Trans>Counting…</Trans>
          </p>
        ) : (
          <p className="m-0 text-muted">
            <Trans>Nothing will be here until the numbers agree.</Trans>
          </p>
        )}
        {(gone ?? looseProblem(saveError)) !== null && (
          <Alert tone="error">{gone ?? looseProblem(saveError)}</Alert>
        )}
        <div className="flex justify-end">
          <Button
            variant="brass"
            isPending={saving}
            isDisabled={!ready}
            onPress={() => void save()}
          >
            {t({
              message: plural(count, {
                one: 'Save rejects for # print',
                other: 'Save rejects for # prints',
              }),
            })}
          </Button>
        </div>
      </Section>
    </>
  );
}
