import {
  type CarbonIconType,
  CheckmarkOutline,
  CloseOutline,
  MisuseOutline,
  OverflowMenuHorizontal,
  PauseOutline,
  Play,
  RadioButtonChecked,
  Repeat,
  WarningAlt,
} from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { useDuration } from '../../../app/units.ts';
import { buttonClass } from '../../../ui/Button.tsx';
import { usePassWords } from '../../printing/PassBars.tsx';
import type { PastCheck, PastRun } from './history.ts';
import type { LoopTotals } from './loops.ts';
import type { PastText } from './pastText.ts';

/** A plate of the past a person opened from the bars, with what is known around it. */
export interface OpenedPast {
  run: PastRun;
  /** The other passes of its file; null for a file that prints its plate once. */
  loop: LoopTotals | null;
  printerName: string;
  /** Its queue and row in words; null once the row is gone, and for a print from no row. */
  place: { queue: string; row: string } | null;
  /** The waits for a check that began with this print. */
  checks: PastCheck[];
}

/** How many pauses, and how many spool changes, are listed before the rest is counted. */
const LISTED = 3;

/**
 * What a plate of the past says when it is tapped or clicked (print history spec): how its print
 * ended, how long it printed, what happened during it in time order, and its clear. A line stands
 * there only when the event happened.
 */
export function PastSheet({
  opened,
  now,
  text,
}: {
  opened: OpenedPast;
  now: string;
  text: PastText;
}) {
  const { t } = useLingui();
  const duration = useDuration();
  const passWords = usePassWords();
  const { run, loop, printerName, place } = opened;
  const pass =
    run.loop === null || loop === null
      ? null
      : passWords({ number: run.loop.pass, planned: loop.passes });
  const last = loop?.endsAt == null ? null : text.moment(loop.endsAt, run.startedAt);
  const queue = place?.queue;
  const row = place?.row;
  const seconds = (Date.parse(run.endedAt) - Date.parse(run.startedAt)) / 1000;
  const span = text.span(run.startedAt, run.endedAt);
  const printed = duration(seconds);
  const sliced = run.slicedS === null ? null : duration(run.slicedS);
  const morePauses = run.pauses.length - LISTED;
  const moreChanges = run.spoolChanges.length - LISTED;
  // The rest is counted right after the last one listed.
  const events = [
    ...run.pauses.slice(0, LISTED).map((pause, index) => ({
      at: pause.from,
      line: (
        <Line key={`p${pause.from}`} icon={PauseOutline} tone="text-pause">
          {text.pause(pause, pause.to)}
        </Line>
      ),
      more:
        index === LISTED - 1 && morePauses > 0
          ? t({
              message: plural(morePauses, { one: 'and # more pause', other: 'and # more pauses' }),
            })
          : null,
    })),
    ...run.spoolChanges.slice(0, LISTED).map((change, index) => ({
      at: change.at,
      line: (
        <Line key={`s${change.slot} ${change.at}`} icon={RadioButtonChecked}>
          {text.spoolChange(change)}
        </Line>
      ),
      more:
        index === LISTED - 1 && moreChanges > 0
          ? t({
              message: plural(moreChanges, {
                one: 'and # more spool change',
                other: 'and # more spool changes',
              }),
            })
          : null,
    })),
    ...opened.checks.map((check) => ({
      at: check.from,
      line: (
        <Line key={`c${check.from}`} icon={WarningAlt} tone="text-check">
          {text.check(check, now)}
        </Line>
      ),
      more: null,
    })),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return (
    <div className="flex flex-col gap-4">
      <span className="[overflow-wrap:anywhere] text-muted">
        {place === null ? (
          printerName
        ) : (
          <Trans>
            {printerName} · queue «{queue}» · row «{row}»
          </Trans>
        )}
      </span>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        <EndLine run={run} text={text} />
        {run.printed && (
          <Line icon={Play}>
            {sliced === null
              ? t`printed ${span}, ${printed}`
              : t`printed ${span}, ${printed} of ${sliced}`}
          </Line>
        )}
        {pass !== null && (
          <Line icon={Repeat}>{last === null ? pass : t`${pass}, all until ${last}`}</Line>
        )}
        {events.flatMap(({ at, line, more }) =>
          more === null
            ? [line]
            : [
                line,
                <li key={`more ${at}`} className="pl-6 text-muted">
                  {more}
                </li>,
              ],
        )}
        <ClearLine run={run} text={text} />
      </ul>
      <Link
        to="/printers/$printerId"
        params={{ printerId: run.printerId }}
        search={{ tab: 'history', run: run.runId }}
        className={buttonClass('plain')}
      >
        <Trans>Open the print</Trans>
      </Link>
    </div>
  );
}

function Line({
  icon: Icon,
  tone = 'text-muted',
  children,
}: {
  icon: CarbonIconType;
  tone?: string;
  children: ReactNode;
}) {
  return (
    <li className="flex items-start gap-2">
      <Icon size={16} aria-hidden="true" className={`mt-0.5 shrink-0 ${tone}`} />
      <span className="[overflow-wrap:anywhere] min-w-0">{children}</span>
    </li>
  );
}

/** How the print ended, in the colour and word of its end, with the reason that was given. */
function EndLine({ run, text }: { run: PastRun; text: PastText }) {
  const at = text.moment(run.endedAt, run.startedAt);
  const by = run.cancelledBy;
  const why = by === null ? text.reason(run) : null;
  const reason = why === null ? null : `: ${why}`;
  if (run.outcome === 'complete') {
    return (
      <Line icon={CheckmarkOutline} tone="text-done">
        <Trans>
          <strong className="font-medium text-done">Finished</strong> at {at}
        </Trans>
      </Line>
    );
  }
  if (run.outcome === 'cancelled') {
    return (
      <Line icon={CloseOutline}>
        {by === null ? (
          <Trans>
            <strong className="font-medium">Cancelled</strong> at {at}
          </Trans>
        ) : (
          <Trans>
            <strong className="font-medium">Cancelled</strong> by {by} at {at}
          </Trans>
        )}
        {reason}
      </Line>
    );
  }
  return (
    <Line icon={MisuseOutline} tone="text-err">
      {run.printed ? (
        <Trans>
          <strong className="font-medium text-err">Failed</strong> at {at}
        </Trans>
      ) : (
        <Trans>
          <strong className="font-medium text-err">Did not start</strong> at {at}
        </Trans>
      )}
      {reason}
    </Line>
  );
}

/** Who cleared the plate, when, and how many of its parts were good. */
function ClearLine({ run, text }: { run: PastRun; text: PastText }) {
  const { t } = useLingui();
  if (run.waiting) return <Line icon={OverflowMenuHorizontal}>{t`waits for clearing`}</Line>;
  if (run.clearedAt === null) return null;
  const at = text.moment(run.clearedAt, run.startedAt);
  const by = run.clearedBy;
  const cleared = by === null ? t`cleared at ${at}` : t`cleared by ${by} at ${at}`;
  const parts = run.parts;
  if (parts === null) return <Line icon={OverflowMenuHorizontal}>{cleared}</Line>;
  const { good, total } = parts;
  return (
    <Line icon={OverflowMenuHorizontal}>
      {cleared}:{' '}
      <Trans>
        {good} of {total} good
      </Trans>
    </Line>
  );
}
