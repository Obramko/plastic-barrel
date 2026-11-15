import { WarningAlt } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import type { PrinterView } from '../../app/api.ts';
import { useTimeText } from './time.ts';

type SpoolRunout = NonNullable<PrinterView['spoolRunout']>;

/**
 * The words for when a spool may run out during a print (main design 4.5.14): a period, or its start
 * alone when the spool may also last to the end of the print. A plate on several tools names the
 * tool, as the start dialog does.
 */
export function useSpoolRunoutText() {
  const { t } = useLingui();
  const time = useTimeText();
  return {
    /**
     * "spool" and "20:50–21:20", for a tile's narrow line: apart, so a narrow tile can cut the word
     * and keep the times whole.
     */
    short(runout: SpoolRunout, now: Date): { spool: string; period: string } {
      const from = time.clock(new Date(runout.from), now);
      const to = time.clock(new Date(runout.to), now);
      const tool = runout.tool;
      const spool =
        tool === null
          ? t({ context: 'printer tile', message: 'spool' })
          : t({ context: 'printer tile', message: `T${tool} spool` });
      const period = runout.untilEnd
        ? t({ context: 'printer tile', message: `from ${from}` })
        : `${from}–${to}`;
      return { spool, period };
    },
    /** "The spool may run out between 20:50 and 21:20.", for the printer page. */
    long(runout: SpoolRunout, now: Date): string {
      const from = time.clock(new Date(runout.from), now);
      const to = time.clock(new Date(runout.to), now);
      const tool = runout.tool === null ? '' : `T${runout.tool}: `;
      return runout.untilEnd
        ? `${tool}${t`The spool may run out after ${from}, or last to the end.`}`
        : `${tool}${t`The spool may run out between ${from} and ${to}.`}`;
    },
  };
}

/**
 * When the spool may run out, in the warning tone, beside a print's end; nothing when the spool
 * lasts or the farm cannot tell. In a tile too narrow for it the word gives way first: the times
 * stay whole, and the full sentence is in the tooltip and for a screen reader.
 */
export function SpoolRunoutMark({
  printer,
  now,
  wide = false,
}: {
  printer: Pick<PrinterView, 'spoolRunout'>;
  now: Date;
  /** The printer page's full sentence; a tile has room for the period only. */
  wide?: boolean;
}) {
  const text = useSpoolRunoutText();
  const runout = printer.spoolRunout ?? null;
  if (runout === null) return null;
  const long = text.long(runout, now);
  const short = text.short(runout, now);
  return (
    <span
      className={`inline-flex min-w-0 items-center gap-1 text-check ${wide ? 'text-body' : 'font-medium text-body'}`}
      title={wide ? undefined : long}
    >
      <WarningAlt size={16} aria-hidden="true" className="shrink-0" />
      {wide ? (
        <span className="text-text">{long}</span>
      ) : (
        <>
          <span aria-hidden="true" className="flex min-w-0 gap-1">
            <span className="truncate">{short.spool}</span>{' '}
            <span className="shrink-0">{short.period}</span>
          </span>
          <span className="sr-only">{long}</span>
        </>
      )}
    </span>
  );
}
