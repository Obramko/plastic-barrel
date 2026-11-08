import { Checkmark, Incomplete, WarningAlt } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { Section } from '../../ui/Section.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { usePermissionLabel } from '../access/permissions.ts';
import { PartThumb } from '../production/bits.tsx';
import { ORDERS_KEY, partsQuery, STOCK_KEY } from '../production/queries.ts';
import { ChangeRejectsDialog, canChangeRejects } from './ChangeRejectsDialog.tsx';
import { useSlotFilaments } from './filamentSets.ts';
import { detailsRunsQuery, PRINT_RUNS_KEY, type PrintRun, Refused, runAllGood } from './queries.ts';
import { Recount } from './Recount.tsx';
import { landedParts } from './RejectsDialog.tsx';

/** What a run's mark says, in an icon and words. */
export function DetailsMark({ run }: { run: Pick<PrintRun, 'details'> }) {
  const { t } = useLingui();
  if (run.details === 'needs_details') {
    return (
      <StatusMark
        icon={Incomplete}
        tone="text-check"
        truncate={false}
        label={t`Some rejected, waiting for the numbers`}
      />
    );
  }
  if (run.details === 'check_rejects') {
    return (
      <StatusMark
        icon={WarningAlt}
        tone="text-check"
        truncate={false}
        label={t`Rejects recovered, check the rejects`}
      />
    );
  }
  return null;
}

const COLUMNS = 'grid gap-x-3 gap-y-2 border-rule border-b py-3 @4xl:items-center @4xl:gap-x-4';
const WIDE_WITH_TICKS =
  '@4xl:grid-cols-[2.75rem_minmax(0,1fr)_minmax(0,1.6fr)_minmax(0,1.4fr)_22rem]';
const WIDE_WITHOUT_TICKS = '@4xl:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_minmax(0,1.4fr)_22rem]';
const WITH_TICKS = `grid-cols-[2.75rem_minmax(0,1fr)] ${WIDE_WITH_TICKS}`;
const WITHOUT_TICKS = `grid-cols-[minmax(0,1fr)] ${WIDE_WITHOUT_TICKS}`;

/** Who started a run and where from: "Tabby, from the printer". */
function useRunOrigin(): (run: Pick<PrintRun, 'source' | 'startedByName'>) => string {
  const { t } = useLingui();
  return ({ source, startedByName }) => {
    const where =
      source === 'printer'
        ? t`from the printer`
        : source === 'manager'
          ? t`from the manager`
          : t`started elsewhere`;
    return startedByName === null ? where : t`${startedByName}, ${where}`;
  };
}

/**
 * "All good" on a recovered run: its parts landed as good already, so this only says nobody has to
 * look at its rejects and removes the mark. Needs `prints.reject`; the caller checks.
 */
function AllGoodButton({ run }: { run: PrintRun }) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const printer = run.printerName;
  const when = useDates().format(new Date(run.createdAt), {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });

  async function press() {
    setPending(true);
    setProblem(null);
    try {
      await runAllGood(api, run.id);
    } catch (error) {
      setPending(false);
      setProblem(
        error instanceof Refused
          ? (errorMessage({ code: error.code, message: error.message }) ??
              t`The server did not take that.`)
          : t`Could not reach the server. Try again in a moment.`,
      );
      return;
    }
    void queryClient.invalidateQueries({ queryKey: PRINT_RUNS_KEY });
    void queryClient.invalidateQueries({ queryKey: STOCK_KEY });
    void queryClient.invalidateQueries({ queryKey: ORDERS_KEY });
  }

  return (
    <>
      <Button
        className="@4xl:w-42"
        isPending={pending}
        aria-label={t`All good, ${printer}, ${when}`}
        onPress={() => void press()}
      >
        {!pending && <Checkmark size={16} aria-hidden="true" />}
        <Trans>All good</Trans>
      </Button>
      {problem !== null && (
        <div className="basis-full">
          <Alert tone="error">{problem}</Alert>
        </div>
      )}
    </>
  );
}

function DetailsRow({
  run,
  ticked,
  decide,
  filaments,
  imageId,
  onTick,
  onEnter,
}: {
  run: PrintRun;
  ticked: boolean;
  /** Whether the person may tick and enter rejects (`prints.reject`). */
  decide: boolean;
  filaments: string;
  imageId: string | null;
  onTick: (ticked: boolean) => void;
  onEnter: () => void;
}) {
  const { t } = useLingui();
  const dates = useDates();
  const origin = useRunOrigin()(run);
  const printer = run.printerName;
  const when = dates.format(new Date(run.createdAt), {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const plate = run.plate?.name ?? '';
  const version = run.plate?.versionNumber ?? 0;
  const first = decide ? 'col-start-2 @4xl:col-start-auto' : '';
  return (
    <li aria-label={printer} className={`${COLUMNS} ${decide ? WITH_TICKS : WITHOUT_TICKS}`}>
      {decide && (
        <Checkbox
          isSelected={ticked}
          onChange={onTick}
          aria-label={t`Count ${printer}, ${when}`}
          className="row-span-4 self-start @4xl:row-span-1 @4xl:self-center"
        />
      )}
      <div className="flex min-w-0 flex-col">
        <span
          className={`[overflow-wrap:anywhere] font-semibold ${ticked || !decide ? '' : 'text-muted'}`}
        >
          {printer}
        </span>
        <span className="mono text-meta text-muted">{when}</span>
      </div>
      <div className={`${first} flex min-w-0 items-center gap-3`}>
        <PartThumb imageId={imageId} />
        <div className="flex min-w-0 flex-col">
          <span className="[overflow-wrap:anywhere] font-medium">{plate}</span>
          <span className="text-meta text-muted">
            {filaments === '' ? t`version ${version}` : t`version ${version}, ${filaments}`}
          </span>
        </div>
      </div>
      <div className={`${first} flex min-w-0 flex-col gap-0.5`}>
        <DetailsMark run={run} />
        <span className="text-meta text-muted">{origin}</span>
      </div>
      {decide && canChangeRejects(run) && (
        <div className={`${first} flex flex-wrap gap-2 @4xl:justify-end`}>
          {run.details === 'check_rejects' && <AllGoodButton run={run} />}
          <Button
            className="@4xl:w-42"
            aria-label={
              run.details === 'check_rejects'
                ? t`Check rejects of ${printer}, ${when}`
                : t`Enter rejects of ${printer}, ${when}`
            }
            onPress={onEnter}
          >
            {run.details === 'check_rejects' ? t`Check rejects` : t`Enter rejects`}
          </Button>
        </div>
      )}
    </li>
  );
}

/** "4 prints: 2 wait for numbers, 2 to check", leaving out a kind that has none. */
function useMixedSummary(): (total: number, waiting: number, recovered: number) => string {
  const { t } = useLingui();
  return (total, waiting, recovered) => {
    const all = t({ message: plural(total, { one: '# print', other: '# prints' }) });
    const parts = [
      waiting > 0
        ? t({
            message: plural(waiting, { one: '# waits for numbers', other: '# wait for numbers' }),
          })
        : null,
      recovered > 0
        ? t({ message: plural(recovered, { one: '# to check', other: '# to check' }) })
        : null,
    ].filter((part) => part !== null);
    const kinds = parts.join(', ');
    return t`${all}: ${kinds}`;
  };
}

/**
 * Production > Needs details (M2c spec 4.3): the prints whose parts wait for the numbers of their
 * rejects, or whose recovered rejects wait for a check, all ticked; a recount of the pile that was
 * counted; what each print gets. People with `prints.reject` untick the prints that are not in the
 * pile and save; everyone else reads the list.
 */
export function NeedsDetailsView() {
  const { t } = useLingui();
  const api = useApi();
  const me = useMe().data;
  const decide = me != null && can(me, 'prints.reject');
  const permission = usePermissionLabel()('prints.reject').label;
  const mixedSummary = useMixedSummary();
  const runsQuery = useQuery(detailsRunsQuery(api));
  const parts = useQuery(partsQuery(api)).data ?? [];
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const [entering, setEntering] = useState<PrintRun | null>(null);
  // Oldest first: a tie in the spread goes to the oldest print.
  const runs = [...(runsQuery.data ?? [])].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  );
  const filaments = useSlotFilaments(runs);
  const ticked = runs.filter((run) => !unticked.has(run.id));
  const total = runs.length;
  const imageOf = (run: PrintRun): string | null => {
    const [first] = landedParts(run);
    return parts.find((part) => part.id === first?.[0])?.imageId ?? null;
  };

  const recovered = runs.filter((run) => run.details === 'check_rejects').length;
  const waiting = total - recovered;
  const summary =
    runsQuery.data === undefined
      ? undefined
      : recovered === 0
        ? t({
            message: plural(total, {
              one: '# print: its parts wait until the numbers are in',
              other: '# prints: their parts wait until the numbers are in',
            }),
          })
        : mixedSummary(total, waiting, recovered);
  const tickedCount = ticked.length;

  return (
    <>
      <PageHeader
        title={t`Needs details`}
        summary={summary === undefined ? undefined : <span>{summary}</span>}
      />
      <div className="flex max-w-[100rem] flex-col gap-6">
        {runsQuery.data === undefined ? (
          <p role={runsQuery.isError ? 'alert' : 'status'} className="m-0 text-muted">
            {runsQuery.isError ? (
              <Trans>Could not load the prints.</Trans>
            ) : (
              <Trans>Loading the prints…</Trans>
            )}
          </p>
        ) : total === 0 ? (
          <p className="m-0 max-w-prose text-muted">
            <Trans>No prints need details.</Trans>
          </p>
        ) : (
          <>
            <Section
              title={t`Prints`}
              divider={false}
              aside={
                decide ? (
                  <span className="text-meta text-muted">{t`${tickedCount} of ${total} ticked`}</span>
                ) : undefined
              }
            >
              {decide && (
                <p className="m-0 max-w-prose text-muted">
                  {recovered === 0 ? (
                    <Trans>
                      Untick the prints whose parts are not in the pile you are counting.
                    </Trans>
                  ) : (
                    <Trans>
                      Untick the prints whose parts are not in the pile you are counting. A print to
                      check already gave its parts; “All good” only removes the mark.
                    </Trans>
                  )}
                </p>
              )}
              <div className="@container flex flex-col">
                <div
                  aria-hidden="true"
                  className={`hidden gap-x-4 border-rule border-t border-b py-2 text-meta text-muted @4xl:grid ${decide ? WIDE_WITH_TICKS : WIDE_WITHOUT_TICKS}`}
                >
                  {decide && <span />}
                  <span>
                    <Trans>Printer</Trans>
                  </span>
                  <span>
                    <Trans>Plate</Trans>
                  </span>
                  <span>
                    <Trans context="why a print is listed">Why</Trans>
                  </span>
                  <span />
                </div>
                <ul className="m-0 flex list-none flex-col border-rule border-t p-0 @4xl:border-t-0">
                  {runs.map((run) => (
                    <DetailsRow
                      key={run.id}
                      run={run}
                      ticked={!unticked.has(run.id)}
                      decide={decide}
                      filaments={filaments(run)}
                      imageId={imageOf(run)}
                      onTick={(on) =>
                        setUnticked((was) => {
                          const next = new Set(was);
                          if (on) next.delete(run.id);
                          else next.add(run.id);
                          return next;
                        })
                      }
                      onEnter={() => setEntering(run)}
                    />
                  ))}
                </ul>
              </div>
            </Section>
            {decide ? (
              <Recount runs={ticked} />
            ) : (
              me != null && (
                <p className="m-0 text-muted">
                  <Trans>Entering the numbers needs the “{permission}” permission.</Trans>
                </p>
              )
            )}
          </>
        )}
      </div>
      {entering !== null && (
        <ChangeRejectsDialog run={entering} onClose={() => setEntering(null)} />
      )}
    </>
  );
}
