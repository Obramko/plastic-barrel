import { Restart } from '@carbon/icons-react';
import type { CSSProperties } from 'react';
import type { Past, PastRun } from './history.ts';
import { type Joined, joinedClass } from './loops.ts';
import type { PastText } from './pastText.ts';

/** The fill of an ended plate: how its print ended (print history spec). */
export const END_FILL: Record<PastRun['outcome'], string> = {
  complete: 'bg-rule text-faint',
  cancelled: 'bg-muted text-ground',
  error: 'bg-err text-ground',
};

/** The stripes of a time the printer could not print, in the colour of its state. */
export const hatched = (token: 'check' | 'off'): CSSProperties => ({
  backgroundImage: `repeating-linear-gradient(135deg, var(--color-${token}) 0 0.1875rem, transparent 0.1875rem 0.375rem)`,
});

/**
 * The past of one printer on its band: the plates it printed with what happened during each, the
 * wait until someone cleared them, and what kept it from printing in between.
 */
export function PastBand({
  runs,
  checks,
  offline,
  restarts,
  now,
  x,
  text,
  stripe,
  nextStart,
  joined,
  passOf,
  onOpen,
}: Pick<Past, 'runs' | 'checks' | 'offline' | 'restarts'> & {
  now: string;
  x: (at: Date | string) => number;
  text: PastText;
  /** The colour of the queue the plate came from, while its row is there. */
  stripe: (run: PastRun) => CSSProperties;
  /** When the printer started its next plate after this moment; null when it has not. */
  nextStart: (after: string) => string | null;
  /** How a pass of a repeated plate stands in its loop's bar, which says its name; else undefined. */
  joined: (run: PastRun) => Joined | undefined;
  /** Which pass of how many it is, in words; null for any other print. */
  passOf: (run: PastRun) => string | null;
  /** A person opened a plate, with the button the popover stands at. */
  onOpen: (run: PastRun, trigger: HTMLElement) => void;
}) {
  return (
    <>
      {runs.map((run) => {
        const cleared = run.waiting ? now : run.clearedAt;
        if (cleared === null) return null;
        // A plate nobody recorded as cleared counts as cleared with a later one: the next print
        // shows that it had left the printer by then.
        const next = nextStart(run.endedAt);
        const until = next !== null && next < cleared ? next : cleared;
        return (
          <span
            key={run.runId}
            aria-hidden="true"
            className="absolute top-1/2 border-faint border-t-2 border-dotted"
            style={{ left: x(run.endedAt), width: Math.max(0, x(until) - x(run.endedAt)) }}
          />
        );
      })}
      {[
        ...checks.map((check) => ({
          ...check,
          token: 'check' as const,
          label: text.check(check, now),
        })),
        ...offline.map((one) => ({ ...one, token: 'off' as const, label: text.offline(one, now) })),
      ].map(({ from, to, token, label }) => (
        <span
          key={`${token} ${from}`}
          role="img"
          aria-label={label}
          title={label}
          className="absolute top-1/2 z-[1] h-3 min-w-1.5 -translate-y-1/2"
          style={{ left: x(from), width: x(to ?? now) - x(from), ...hatched(token) }}
        />
      ))}
      {runs.map((run) => {
        const left = x(run.startedAt);
        const width = x(run.endedAt) - left;
        const label = [text.run(run), passOf(run)].filter((part) => part !== null).join(', ');
        const place = joined(run);
        return (
          <button
            key={run.runId}
            type="button"
            aria-label={label}
            title={label}
            onClick={(event) => onOpen(run, event.currentTarget)}
            className={`absolute inset-y-2 z-[2] flex cursor-pointer items-center gap-1 overflow-hidden rounded-sm p-0 text-left text-meta outline-brass-hi focus-visible:outline-2 ${place?.before === true ? 'border-0 border-ground border-l' : 'border-0 pr-1'} ${END_FILL[run.outcome]} ${joinedClass(place, width)}`}
            style={{ left, width }}
          >
            {run.pauses.map((pause) => (
              <span
                key={pause.from}
                aria-hidden="true"
                title={text.pause(pause, pause.to)}
                className="absolute inset-y-0 bg-pause/40"
                style={{
                  left: x(pause.from) - left,
                  width: Math.max(2, x(pause.to) - x(pause.from)),
                }}
              />
            ))}
            {place?.before !== true && (
              <span
                aria-hidden="true"
                className="relative h-full w-1 shrink-0"
                style={stripe(run)}
              />
            )}
            {place === undefined && <span className="relative truncate">{run.plateName}</span>}
          </button>
        );
      })}
      {runs.map((run) => (
        <PlateMarks key={run.runId} run={run} x={x} text={text} />
      ))}
      {restarts.map((restart) => {
        const label = text.restart(restart);
        return (
          <span
            key={restart.at}
            role="img"
            aria-label={label}
            title={label}
            className="absolute bottom-0 z-[3] flex -translate-x-1/2 text-muted"
            style={{ left: x(restart.at) }}
          >
            <Restart size={12} aria-hidden="true" />
          </span>
        );
      })}
    </>
  );
}

/** The marks that stand out of a plate: its spool changes, and a dot for the parts that failed. */
function PlateMarks({
  run,
  x,
  text,
}: {
  run: PastRun;
  x: (at: Date | string) => number;
  text: PastText;
}) {
  return (
    <>
      {run.spoolChanges.map((change) => {
        const label = text.spoolChange(change);
        return (
          <span
            key={`${change.slot} ${change.at}`}
            role="img"
            aria-label={label}
            title={label}
            className="absolute inset-y-1.5 z-[3] w-0.5 -translate-x-1/2 bg-text"
            style={{ left: x(change.at) }}
          >
            <span className="absolute -top-0.5 left-1/2 size-2 -translate-x-1/2 rounded-full bg-text" />
          </span>
        );
      })}
      {run.parts !== null && run.parts.good < run.parts.total && (
        <span
          aria-hidden="true"
          className="absolute top-1 z-[3] size-2 -translate-x-1/2 rounded-full bg-err ring-1 ring-ground"
          style={{ left: Math.max(x(run.endedAt), x(run.startedAt) + 6) }}
        />
      )}
    </>
  );
}
