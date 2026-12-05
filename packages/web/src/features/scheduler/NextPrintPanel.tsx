import { ArrowRight, WarningAlt } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import type { PrinterView } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { Button } from '../../ui/Button.tsx';
import { Section } from '../../ui/Section.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { useTimeText } from '../farm/time.ts';
import { useOpenRuns } from '../printing/useOpenRuns.ts';
import { useQueueName } from '../queues/queueText.ts';
import { useNothingWhy, usePlateName, useStartWhy } from './decisionText.tsx';
import { PassedOverLine } from './PassedOverLine.tsx';
import {
  type Decision,
  type DecisionLogEntry,
  usePrinterDecisionLog,
  useSchedulerNext,
} from './queries.ts';

export interface NextPrintPanelProps {
  printer: PrinterView;
  /** The printer's decision at the last run; undefined when it was not ready then. */
  decision: Decision | undefined;
  /** The answer is still on its way. */
  loading: boolean;
  /** The answer could not be read. */
  failed: boolean;
  /** Opens the Print tab, where the next row is explained and another row can be chosen. */
  onDetails: () => void;
}

/** How close a logged start and the run it opened are, for "Why this plate". */
const SAME_START_MS = 5 * 60_000;

/**
 * Why the plate on the bed is there (owner, 24 November): the newest start of the decision log on
 * this printer that opened its current run, the same plate within a few minutes of the run.
 */
function useWhyThisPlate(printer: PrinterView, enabled: boolean): DecisionLogEntry | null {
  const run = useOpenRuns().get(printer.id);
  const log = usePrinterDecisionLog(printer.id, enabled && run !== undefined).data ?? [];
  if (run === undefined || run.plate === null) return null;
  const opened = new Date(run.createdAt).getTime();
  return (
    log.find(
      (entry) =>
        entry.outcome === 'started' &&
        entry.plateId === run.plate?.id &&
        Math.abs(new Date(entry.at).getTime() - opened) <= SAME_START_MS,
    ) ?? null
  );
}

/**
 * The scheduler's panel on a printer's overview (rethink spec 14.4, owner 24 November): why the
 * plate on the bed is there, from the decision log; then what the player takes next, from which
 * queue and why in one sentence, and the queues it passed over, or why it would start nothing.
 */
export function NextPrintPanel({
  printer,
  decision: decided,
  loading,
  failed,
  onDetails,
}: NextPrintPanelProps) {
  const { t } = useLingui();
  const now = useNow();
  const plateName = usePlateName();
  const queueName = useQueueName();
  const startWhy = useStartWhy();
  const nothingWhy = useNothingWhy();
  const dates = useDates();
  const time = useTimeText();
  // A printer that prints gets no decision at a run; "next" is its first start in the forecast,
  // after a visit clears it, or for a printer that is not ready what it would take if free now.
  const next = useSchedulerNext().data?.find((one) => one.printerId === printer.id);
  const decision = decided ?? (printer.mode === 'auto' ? next : undefined);
  const clearedAt =
    decided === undefined && next?.clearedAt != null ? new Date(next.clearedAt) : null;
  const cleared = clearedAt === null ? '' : time.clock(clearedAt, now);
  const why = useWhyThisPlate(printer, !failed);
  const whyStart = why?.decision?.start ?? null;

  const details = (
    <Button variant="quiet" onPress={onDetails} className="-mx-4 self-start">
      {t({ message: 'Details', context: 'a link to the printer’s Print tab' })}
      <ArrowRight size={16} aria-hidden="true" />
    </Button>
  );

  const whyBlock =
    why === null || whyStart === null ? null : (
      <div className="flex flex-col gap-1 rounded-control bg-field p-3">
        <span className="font-medium text-meta text-muted">
          {t`Why this plate · ${dates.time(new Date(why.at))}`}
        </span>
        <p className="m-0">
          {t`Took ${plateName(whyStart.plateName)} from ${queueName(whyStart.queue)}: it ${startWhy(whyStart, new Date(why.at))}.`}
        </p>
        <Link
          to="/decision-log"
          search={{ printer: printer.id }}
          className="inline-flex min-h-11 items-center self-start text-meta text-brass-hi"
        >
          {t`All decisions of this printer`}
        </Link>
      </div>
    );

  let body: ReactNode = (
    <p className="m-0 text-muted">{t`The scheduler decides once the printer is free.`}</p>
  );
  if (failed) {
    body = (
      <p role="alert" className="m-0 text-muted">
        {t`Could not load the scheduler’s decision.`}
      </p>
    );
  } else if (loading) {
    body = (
      <p role="status" className="m-0 text-muted">
        {t`Loading the scheduler’s decision…`}
      </p>
    );
  } else if (decision !== undefined) {
    const start = decision.start;
    const passed = decision.passedOver;
    body = (
      <div className="flex flex-col gap-2">
        {decision.outcome === 'waiting' && (
          <StatusMark
            icon={WarningAlt}
            tone="text-check"
            label={t`Waits for a start confirmation`}
            truncate={false}
          />
        )}
        {start === null ? (
          <p className="m-0">
            {nothingWhy(decision)}
            {clearedAt !== null && ` ${t`That is once it is cleared at ${cleared}.`}`}
          </p>
        ) : (
          <>
            <span className="font-semibold">{plateName(start.plateName)}</span>
            {clearedAt !== null && (
              <p className="m-0">
                {t`Prints from ${time.clock(new Date(start.printAt), now)}, once it is cleared at ${cleared}.`}
              </p>
            )}
            <p className="m-0 text-muted">
              {t`From ${queueName(start.queue)}: it ${startWhy(start, now)}.`}
              {decided === undefined &&
                clearedAt === null &&
                ` ${t`That is if it were free now; it decides again when it is cleared.`}`}
            </p>
          </>
        )}
        {passed.length > 0 && (
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-meta text-muted">
            {passed.map((one) => (
              <PassedOverLine key={one.queue.id} passed={one} />
            ))}
          </ul>
        )}
        {details}
      </div>
    );
  }

  return (
    <Section title={t`Next print`}>
      <div className="flex flex-col gap-3">
        {whyBlock}
        {body}
      </div>
    </Section>
  );
}
