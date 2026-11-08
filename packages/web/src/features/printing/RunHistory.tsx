import { ChevronRight, Link as LinkIcon, MisuseOutline } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { can, useMe } from '../../app/session.ts';
import { Button } from '../../ui/Button.tsx';
import { Section } from '../../ui/Section.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { BindRunDialog, canBind } from './BindRun.tsx';
import { ChangeRejectsDialog, canChangeRejects } from './ChangeRejectsDialog.tsx';
import { DetailsMark } from './NeedsDetails.tsx';
import { type PrintRun, printerRunsQuery, runsQuery } from './queries.ts';
import { usePartNames } from './RejectsDialog.tsx';
import { useLineText, useRunReason } from './runText.ts';

const SHOWN = 10;

function useResult(): (run: PrintRun) => string {
  const { t } = useLingui();
  return (run) => {
    if (run.outcome === 'complete') return t`Finished`;
    if (run.outcome === 'cancelled') return t`Cancelled`;
    if (run.outcome === 'error') {
      return run.reachedAt.printing === undefined ? t`Did not start` : t`Failed`;
    }
    return t`Under way`;
  };
}

/** One run in a list. `batchId` keeps to what the run gives that batch; `printer` names the printer. */
function RunRow({
  run,
  batchId,
  showPrinter,
}: {
  run: PrintRun;
  batchId?: string;
  showPrinter: boolean;
}) {
  const { t } = useLingui();
  const dates = useDates();
  const reasonText = useRunReason();
  const lineText = useLineText();
  const result = useResult();
  const partName = usePartNames(run);
  const me = useMe().data;
  const decide = me != null && can(me, 'prints.reject');
  const [changing, setChanging] = useState(false);
  const [binding, setBinding] = useState(false);
  const name = run.path?.slice(run.path.lastIndexOf('/') + 1) ?? '';
  const plateName = run.plate?.name ?? '';
  const versionNumber = run.plate?.versionNumber ?? 0;
  const when = dates.format(new Date(run.createdAt), {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const who = run.startedByName;
  const printerName = run.printerName;
  const lines = run.allocation.filter((line) => batchId === undefined || line.batchId === batchId);
  // What the run rejected, in the parts it landed: the numbers a person with no permission reads.
  const rejected = Object.entries(run.rejects).filter(([, count]) => count > 0);
  const what =
    run.plate === null ? t`${name}, no plate` : t`${plateName}, version ${versionNumber}`;
  return (
    <li
      className={`grid gap-x-4 gap-y-0.5 border-rule border-t py-2 first:border-t-0 ${decide ? 'desk:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,2fr)_13.5rem]' : 'desk:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,2fr)]'}`}
    >
      <span className="flex min-w-0 flex-col">
        <span className="[overflow-wrap:anywhere] font-medium">
          {showPrinter ? run.printerName : what}
        </span>
        {showPrinter && <span className="[overflow-wrap:anywhere] text-sm">{what}</span>}
        <span className="text-muted text-sm">{who === null ? when : t`${when}, ${who}`}</span>
      </span>
      <span className="flex min-w-0 flex-col">
        <span>{result(run)}</span>
        {run.reason !== null && run.outcome !== 'complete' && (
          <span className="text-muted text-sm">{reasonText(run.reason)}</span>
        )}
        <DetailsMark run={run} />
      </span>
      <span className="flex min-w-0 flex-col text-muted text-sm">
        {lines.map((line) => (
          <span key={`${line.partId}-${line.batchId}`}>{lineText(line)}</span>
        ))}
        {run.allocation.length === 0 && run.plate === null && (
          <span>
            <Trans>no parts</Trans>
          </span>
        )}
        {rejected.map(([partId, count]) => {
          const part = partName(partId);
          return (
            <StatusMark
              key={partId}
              icon={MisuseOutline}
              tone="text-err"
              truncate={false}
              label={t`${part}: ${count} rejected`}
            />
          );
        })}
        {(run.outcome === 'cancelled' || run.outcome === 'error') && (
          <span>
            <Trans>nothing to enter</Trans>
          </span>
        )}
      </span>
      {decide && canBind(run) && (
        <span className="flex items-start desk:justify-end">
          <Button
            className="w-full"
            aria-label={t`Bind to a plate: ${name}, ${when}`}
            onPress={() => setBinding(true)}
          >
            <LinkIcon size={16} aria-hidden="true" />
            <Trans>Bind to a plate</Trans>
          </Button>
        </span>
      )}
      {decide && canChangeRejects(run) && (
        <span className="flex items-start desk:justify-end">
          <Button
            className="w-full"
            aria-label={
              run.details === 'needs_details'
                ? t`Enter rejects of ${printerName}, ${when}`
                : run.details === 'check_rejects'
                  ? t`Check rejects of ${printerName}, ${when}`
                  : t`Rejects of ${printerName}, ${when}`
            }
            onPress={() => setChanging(true)}
          >
            {run.details === 'needs_details'
              ? t`Enter rejects`
              : run.details === 'check_rejects'
                ? t`Check rejects`
                : t`Rejects`}
          </Button>
        </span>
      )}
      {changing && <ChangeRejectsDialog run={run} onClose={() => setChanging(false)} />}
      {binding && <BindRunDialog run={run} onClose={() => setBinding(false)} />}
    </li>
  );
}

function RunRows({
  runs,
  batchId,
  showPrinter = false,
}: {
  runs: PrintRun[];
  batchId?: string;
  showPrinter?: boolean;
}) {
  return (
    <ul className="m-0 flex list-none flex-col p-0">
      {runs.map((run) => (
        <RunRow
          key={run.id}
          run={run}
          showPrinter={showPrinter}
          {...(batchId === undefined ? {} : { batchId })}
        />
      ))}
    </ul>
  );
}

/** "Prints from the manager": the printer's last runs (decision 9). */
export function RunHistory({ printerId }: { printerId: string }) {
  const { t } = useLingui();
  const api = useApi();
  const runs = useQuery(printerRunsQuery(api, printerId, SHOWN)).data ?? [];
  if (runs.length === 0) return null;
  return (
    <Section title={t`Prints from the manager`}>
      <RunRows runs={runs} />
    </Section>
  );
}

/**
 * The prints of a batch on an order's page (screen M14): open while the batch still needs parts,
 * folded into one line once it does not.
 */
export function BatchRuns({ batchId, folded }: { batchId: string; folded: boolean }) {
  const { t } = useLingui();
  const api = useApi();
  const runs = useQuery(runsQuery(api, { batchId })).data ?? [];
  const [open, setOpen] = useState(!folded);
  if (runs.length === 0) return null;
  const count = runs.length;
  if (!open) {
    return (
      <Button variant="quiet" className="self-start" onPress={() => setOpen(true)}>
        <ChevronRight size={16} aria-hidden="true" />
        {t({
          message: plural(count, {
            one: '# print for this batch',
            other: '# prints for this batch',
          }),
        })}
      </Button>
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <h4 className="m-0 font-semibold text-body">
        <Trans>Prints for this batch</Trans>
      </h4>
      <RunRows runs={runs} batchId={batchId} showPrinter />
    </div>
  );
}

/** Where a plate printed, its versions together (screen M14). */
export function PlateRuns({ plateId }: { plateId: string }) {
  const { t } = useLingui();
  const api = useApi();
  const runs = useQuery(runsQuery(api, { plateId })).data ?? [];
  if (runs.length === 0) return null;
  return (
    <Section title={t`Prints`}>
      <RunRows runs={runs} showPrinter />
    </Section>
  );
}
