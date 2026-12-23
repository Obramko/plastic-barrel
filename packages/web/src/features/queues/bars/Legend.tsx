import { Repeat, Restart } from '@carbon/icons-react';
import { Trans } from '@lingui/react/macro';
import type { ReactNode } from 'react';
import type { Queue } from '../queries.ts';
import { queueColourCss } from '../queueColour.ts';
import { useQueueName } from '../queueText.ts';
import { hatched } from './PastBand.tsx';

/** The marks the legend knows, in the order it lists them. */
export type LegendMark =
  | 'error'
  | 'cancelled'
  | 'complete'
  | 'printing'
  | 'forecast'
  | 'listOrder'
  | 'repeats'
  | 'paused'
  | 'spool'
  | 'rejects'
  | 'waits'
  | 'check'
  | 'offline'
  | 'restart'
  | 'measurement'
  | 'visit'
  | 'presence';

const SWATCH = 'inline-block h-3 w-5 rounded-sm';

/** What the marks on the visible stretch of the bars mean; a mark that is not there is left out. */
export function Legend({ queues, marks }: { queues: Queue[]; marks: ReadonlySet<LegendMark> }) {
  const queueName = useQueueName();
  const seen = new Map<string, Queue>();
  for (const queue of queues) {
    const key = queue.preset ?? queue.id;
    if (!seen.has(key)) seen.set(key, queue);
  }
  const entries: Array<[LegendMark, ReactNode, ReactNode]> = [
    ['error', <span key="s" className={`${SWATCH} bg-err`} />, <Trans key="t">failed</Trans>],
    [
      'cancelled',
      <span key="s" className={`${SWATCH} bg-muted`} />,
      <Trans key="t">cancelled</Trans>,
    ],
    ['complete', <span key="s" className={`${SWATCH} bg-rule`} />, <Trans key="t">printed</Trans>],
    [
      'printing',
      <span
        key="s"
        className={`relative overflow-hidden border border-busy bg-surface-hover ${SWATCH}`}
      >
        <span className="absolute inset-y-0 left-0 w-1/2 bg-busy/30" />
      </span>,
      <Trans key="t">printing now</Trans>,
    ],
    [
      'forecast',
      <span key="s" className={`border border-control-edge border-dashed ${SWATCH}`} />,
      <Trans key="t">forecast</Trans>,
    ],
    [
      'listOrder',
      <span key="s" className={`border border-control-edge border-dotted ${SWATCH}`} />,
      <Trans key="t">in list order: its scheduler gave no forecast</Trans>,
    ],
    [
      'repeats',
      <Repeat key="s" size={14} className="text-muted" />,
      <Trans key="t">one file prints the plate several times</Trans>,
    ],
    ['paused', <span key="s" className={`${SWATCH} bg-pause/40`} />, <Trans key="t">paused</Trans>],
    [
      'spool',
      <span key="s" className="relative inline-block h-3 w-0.5 bg-text">
        <span className="absolute -top-0.5 left-1/2 size-1.5 -translate-x-1/2 rounded-full bg-text" />
      </span>,
      <Trans key="t">spool change</Trans>,
    ],
    [
      'rejects',
      <span key="s" className="inline-block size-2 rounded-full bg-err" />,
      <Trans key="t">rejects at clearing</Trans>,
    ],
    [
      'waits',
      <span key="s" className="inline-block w-5 border-faint border-t-2 border-dotted" />,
      <Trans key="t">waits for clearing</Trans>,
    ],
    [
      'check',
      <span key="s" className={SWATCH} style={hatched('check')} />,
      <Trans key="t">waited for a check</Trans>,
    ],
    [
      'offline',
      <span key="s" className={SWATCH} style={hatched('off')} />,
      <Trans key="t">was offline</Trans>,
    ],
    [
      'restart',
      <Restart key="s" size={12} className="text-muted" />,
      <Trans key="t">Klipper restart</Trans>,
    ],
    [
      'measurement',
      <span key="s" className={`caution-tape ${SWATCH}`} />,
      <Trans key="t">bed measurement</Trans>,
    ],
    [
      'visit',
      <span key="s" className="inline-block h-3 w-0.5 bg-brass-hi" />,
      <Trans key="t">planned visit</Trans>,
    ],
    [
      'presence',
      <span key="s" className={`${SWATCH} bg-surface`} />,
      <Trans key="t">someone is here</Trans>,
    ],
  ];
  return (
    // What it lists changes as the strip moves. On a computer it keeps two lines of room above the
    // strip, and on a phone, where it can need more, it stands below; so the strip stays in place.
    <div className="order-last flex flex-wrap content-start items-center gap-x-4 gap-y-1 text-meta text-muted desk:order-none desk:min-h-10">
      {[...seen.entries()].map(([key, queue]) => (
        <span key={key} className="inline-flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="inline-block h-3 w-1 rounded-full"
            style={{ background: queueColourCss(queue.colour) }}
          />
          {queueName(queue)}
        </span>
      ))}
      {entries
        .filter(([name]) => marks.has(name))
        .map(([name, swatch, word]) => (
          <span key={name} className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className="inline-flex items-center">
              {swatch}
            </span>
            {word}
          </span>
        ))}
    </div>
  );
}
