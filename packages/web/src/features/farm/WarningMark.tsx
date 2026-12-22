import { WarningAlt } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import type { PrinterView } from '../../app/api.ts';
import { useWarningText } from '../printer/warningText.ts';

/** The open warnings of one printer, worded once for every way the farm page shows them. */
export interface WarningSummary {
  count: number;
  /** What the marker says: the warning itself, or "2 warnings". */
  text: string;
  /** Every warning's words, for a tooltip. */
  names: string;
  /** The whole thing for a screen reader that reads the tile as one link: the count, then the names. */
  description: string;
}

/**
 * Works out what a printer's open warnings say, or null when it has none. Any condition counts,
 * including a bed out of level; whether to show it is up to the tile, since a warning is not a reason
 * for a person to come (see `attention.ts`).
 */
export function useWarningSummary(): (printer: PrinterView) => WarningSummary | null {
  const { t } = useLingui();
  const say = useWarningText();
  return (printer) => {
    const { warnings } = printer;
    const first = warnings[0];
    if (first === undefined) return null;
    const names = warnings.map(say).join('; ');
    if (warnings.length === 1) return { count: 1, text: names, names, description: names };
    const count = warnings.length;
    const text = t({ message: plural(count, { one: '# warning', other: '# warnings' }) });
    return { count, text, names, description: `${text}: ${names}` };
  };
}

/**
 * The state of a tile joined with what its filament sensors see (`useFilamentNote`) and its warnings,
 * for the description of the link that is the tile.
 */
export function describedWith(
  state: string,
  summary: WarningSummary | null,
  filament: string | null = null,
): string {
  return [state, filament, summary?.description].filter((part) => part != null).join('. ');
}

/**
 * A printer's open warnings as an icon and words in the check colour, the same as "No filament", so
 * colour is never the only sign. The words wrap and are never cut, so what holds them has to grow.
 * With `compact` only the icon stays, with the count when there is more than one; the words are then
 * the link's name, which the card builds with `describedWith`.
 */
export function WarningMark({
  summary,
  compact = false,
}: {
  summary: WarningSummary;
  compact?: boolean;
}) {
  return (
    <span
      data-warning-mark=""
      {...(compact ? {} : { title: summary.names })}
      className="inline-flex min-w-0 items-start gap-1 font-medium text-check text-meta"
    >
      <WarningAlt size={14} aria-hidden="true" className="mt-px shrink-0" />
      {compact ? (
        summary.count > 1 && <span className="mono">{summary.count}</span>
      ) : (
        <>
          <span className="min-w-0 break-words">{summary.text}</span>
          {summary.count > 1 && <span className="sr-only">: {summary.names}</span>}
        </>
      )}
    </span>
  );
}
