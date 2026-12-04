import { useLingui } from '@lingui/react/macro';
import type { CSSProperties } from 'react';
import type { PrinterStats } from './queries.ts';

type Time = PrinterStats['time'];
type Part = 'printingS' | 'waitingS' | 'idleS' | 'unavailableS';

/** Idle time is drawn in stripes, so it stays apart from the solid grey of unavailable time. */
const IDLE: CSSProperties = {
  backgroundImage:
    'repeating-linear-gradient(135deg, var(--color-faint) 0 0.1875rem, var(--color-field) 0.1875rem 0.375rem)',
};

/** The parts of a printer's time in the order the bar draws them, with the look of each. */
export const TIME_PARTS: ReadonlyArray<{ part: Part; className: string; style?: CSSProperties }> = [
  { part: 'printingS', className: 'bg-busy' },
  { part: 'waitingS', className: 'bg-done' },
  { part: 'idleS', className: '', style: IDLE },
  { part: 'unavailableS', className: 'bg-off' },
];

/** The words for each part of a printer's time. */
export function useTimeWords(): Record<Part, string> {
  const { t } = useLingui();
  return {
    printingS: t({ context: 'printer time', message: 'Printing' }),
    waitingS: t({ context: 'printer time', message: 'Waiting for a person' }),
    idleS: t({ context: 'printer time', message: 'Idle' }),
    unavailableS: t({ context: 'printer time', message: 'Unavailable' }),
  };
}

/** One mark of a part's look, for a legend. */
export function TimeSwatch({ part }: { part: Part }) {
  const look = TIME_PARTS.find((one) => one.part === part);
  return (
    <span
      aria-hidden="true"
      className={`inline-block size-2.5 shrink-0 rounded-sm ${look?.className ?? ''}`}
      style={look?.style}
    />
  );
}

/**
 * How a printer spent a period as one bar: printing, waiting for a person, idle and unavailable,
 * each as wide as its share. Its label says the shares in words, since colour is not the only sign.
 */
export function TimeBar({ time, size = 'small' }: { time: Time; size?: 'small' | 'large' }) {
  const { t, i18n } = useLingui();
  const words = useTimeWords();
  const share = (seconds: number) => (time.periodS === 0 ? 0 : seconds / time.periodS);
  const label = TIME_PARTS.map(({ part }) => {
    const value = i18n.number(share(time[part]) * 100, {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    });
    const name = TIME_PARTS[0]?.part === part ? words[part] : words[part].toLowerCase();
    return t({ context: 'printer time', message: `${name} ${value} %` });
  }).join(', ');
  return (
    <span
      role="img"
      aria-label={label}
      className={`inline-flex overflow-hidden rounded-full bg-field ${
        size === 'small' ? 'h-2.5 w-28 desk:w-36' : 'h-3.5 w-full'
      }`}
    >
      {TIME_PARTS.map(({ part, className, style }) =>
        time[part] === 0 ? null : (
          <span
            key={part}
            className={`block h-full ${className}`}
            style={{ ...style, width: `${share(time[part]) * 100}%` }}
          />
        ),
      )}
    </span>
  );
}
