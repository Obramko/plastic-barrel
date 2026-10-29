import { ProgressBar as AriaProgressBar } from 'react-aria-components';

export interface ProgressBarProps {
  label: string;
  /** The share done, from 0 to 1. */
  value: number;
  /** The run has gone past its estimate: the bar stays full and turns to the check colour. */
  overrun?: boolean;
  /** The run is paused: the bar turns grey. */
  paused?: boolean;
  /** What a screen reader says instead of the percentage, such as "Past estimate by 20 min". */
  valueText?: string;
  /**
   * `large` for the one print a page is about; `medium` where the bar has a row of its own, such as
   * on a large card; `thin` beside other numbers, such as in a tile.
   */
  size?: 'thin' | 'medium' | 'large';
}

const HEIGHTS = { thin: 'h-1.5', medium: 'h-2', large: 'h-3' } as const;

/** A thin bar for the progress of a print; the numbers beside it carry the detail. */
export function ProgressBar({
  label,
  value,
  overrun = false,
  paused = false,
  valueText,
  size = 'thin',
}: ProgressBarProps) {
  const percent = overrun ? 100 : Math.round(Math.min(1, Math.max(0, value)) * 100);
  const fill = overrun ? 'bg-check' : paused ? 'bg-off' : 'bg-busy';
  return (
    <AriaProgressBar
      aria-label={label}
      value={percent}
      {...(valueText === undefined ? {} : { valueLabel: valueText })}
      data-overrun={overrun || undefined}
      data-size={size}
      className={`field ${HEIGHTS[size]} w-full overflow-hidden rounded-full border-0`}
    >
      <span className={`block h-full rounded-full ${fill}`} style={{ width: `${percent}%` }} />
    </AriaProgressBar>
  );
}
