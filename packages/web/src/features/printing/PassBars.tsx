import { useLingui } from '@lingui/react/macro';
import type { ReactNode } from 'react';
import type { PrinterView } from '../../app/api.ts';
import { ProgressBar } from '../../ui/ProgressBar.tsx';
import { secondsUntil, useTimeText } from '../farm/time.ts';
import { PrinterTimeSource } from './PrintTimeSource.tsx';

type Passes = NonNullable<PrinterView['passes']>;

type Pass = Pick<Passes, 'number' | 'planned'>;

/** "Pass 3 of 5", or "Pass 3" while nobody knows how many come. */
function usePassName(): (pass: Pass) => string {
  const { t } = useLingui();
  return ({ number, planned }) =>
    planned === null ? t`Pass ${number}` : t`Pass ${number} of ${planned}`;
}

/** The same within a sentence: "pass 3 of 5". */
export function usePassWords(): (pass: Pass) => string {
  const { t } = useLingui();
  return ({ number, planned }) =>
    planned === null ? t`pass ${number}` : t`pass ${number} of ${planned}`;
}

/** The state of a printer with its pass, in one line: "Printing, pass 3 of 5". */
export function useInPass(): (state: string, passes: Passes) => string {
  const { t } = useLingui();
  return (state, { number, planned }) =>
    planned === null ? t`${state}, pass ${number}` : t`${state}, pass ${number} of ${planned}`;
}

/**
 * The bar of the pass under way and, right under it, the bar of the whole print; the first alone
 * while the number of passes is open (repeated G-code design 5.6).
 */
function PassBars({
  passes,
  size,
  paused = false,
}: {
  passes: Passes;
  size: 'thin' | 'large';
  paused?: boolean;
}) {
  const { t } = useLingui();
  const passName = usePassName();
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-1">
      <ProgressBar
        size={size}
        value={passes.progress ?? 0}
        label={passName(passes)}
        paused={paused}
      />
      {passes.planned !== null && (
        <ProgressBar
          size={size}
          value={passes.printProgress ?? 0}
          label={t`Whole print`}
          paused={paused}
        />
      )}
    </span>
  );
}

/** The progress of a print that repeats its plate, on a tile: thin bars and both end times. */
export function PassTileLine({
  printer,
  passes,
  now,
}: {
  printer: PrinterView;
  passes: Passes;
  now: Date;
}) {
  const { t } = useLingui();
  const time = useTimeText();
  const { number, planned } = passes;
  const line = (name: string, endsAt: string | null) => (
    <span className="flex justify-end gap-2">
      <span>{name}</span>
      {endsAt !== null && <span className="text-text">{time.clock(new Date(endsAt), now)}</span>}
    </span>
  );
  return (
    <span className="flex w-full min-w-0 items-center gap-2">
      <PassBars passes={passes} size="thin" />
      <span className="mono flex shrink-0 flex-col text-meta text-muted leading-tight">
        {line(planned === null ? t`pass ${number}` : `${number}/${planned}`, passes.endsAt)}
        {planned !== null &&
          line(t({ context: 'end of the whole print', message: 'all' }), printer.endsAt)}
      </span>
    </span>
  );
}

/**
 * The progress of a print that repeats its plate, on the printer page: the pass on the line above
 * the bars, the whole print on the line below, each with its end time and the time left.
 */
export function PassProgress({
  printer,
  passes,
  now,
}: {
  printer: PrinterView;
  passes: Passes;
  now: Date;
}) {
  const { t } = useLingui();
  const time = useTimeText();
  const passName = usePassName();
  const paused = printer.state === 'paused';
  const line = (name: string, endsAt: string | null, source?: ReactNode) => (
    <span className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      <span className="font-medium">{name}</span>
      {!paused &&
        (endsAt === null ? (
          <span className="text-muted">{t`No end time yet`}</span>
        ) : (
          <span className="inline-flex items-center gap-3">
            {/* Before the time, so the two times stay under each other. */}
            {source}
            <span className="mono font-semibold text-heading">
              {time.clock(new Date(endsAt), now)}
            </span>
            <span className="mono text-muted">
              {time.left(secondsUntil(new Date(endsAt), now))}
            </span>
          </span>
        ))}
    </span>
  );
  return (
    <div className="flex flex-col gap-2">
      {line(passName(passes), passes.endsAt)}
      <PassBars passes={passes} size="large" paused={paused} />
      {passes.planned !== null &&
        line(t`Whole print`, printer.endsAt, <PrinterTimeSource printer={printer} />)}
    </div>
  );
}
