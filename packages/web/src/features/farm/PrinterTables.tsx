import { ArrowDown, ArrowUp, Time, Upload, WarningAlt } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import type { TableSort, TableSortColumn } from '@plastic-barrel/core';
import { Link } from '@tanstack/react-router';
import { useContext, useId } from 'react';
import { Button } from 'react-aria-components';
import type { PrinterView } from '../../app/api.ts';
import { ProgressBar } from '../../ui/ProgressBar.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { useReceiving } from '../files/distribution.ts';
import { PrinterTimeSource } from '../printing/PrintTimeSource.tsx';
import { SpoolGramsSource } from '../spools/SpoolGrams.tsx';
import { useSpoolTitle } from '../spools/spoolTitle.ts';
import { useColumnTexts } from './display.ts';
import { FilamentMark, useFilamentWords } from './FilamentMark.tsx';
import { ListSearchContext } from './farmOrder.ts';
import { ModeMark } from './ModeMark.tsx';
import { PrinterPicture, usePrintPicture } from './PrinterPicture.tsx';
import { receivingPercent } from './PrinterTile.tsx';
import { RestartMark } from './RestartMark.tsx';
import { hasSpoolRunoutMark, SpoolRunoutMark } from './spoolRunout.tsx';
import { OUT_OF_SERVICE_TILE } from './states.tsx';
import { type PrinterStatus, usePrinterStatus } from './status.ts';
import { parseSort } from './tableSort.ts';
import { useTimeText } from './time.ts';
import {
  describedWith,
  useWarningSummary,
  WarningMark,
  type WarningSummary,
} from './WarningMark.tsx';

function Photo({
  printer,
  size,
}: {
  printer: PrinterView;
  size: 'size-8' | 'size-10' | 'size-20' | 'size-24';
}) {
  // The tall table shows what the printer prints or is about to; the small photos stay the printer's.
  const big = size === 'size-20' || size === 'size-24';
  const print = usePrintPicture()(printer);
  return (
    <PrinterPicture
      printer={printer}
      print={big ? print : null}
      className={`${size} shrink-0 rounded-control bg-ground object-contain`}
    />
  );
}

/** What is wrong with the filament beside a pause, or why a check is needed, after the state. */
function Reason({ status, wrap = '' }: { status: PrinterStatus; wrap?: string }) {
  if (status.filamentNote !== null) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 font-medium text-check text-meta">
        <WarningAlt size={14} aria-hidden="true" />
        {status.filamentNote}
      </span>
    );
  }
  if (status.checkReason !== null) {
    return <span className={`min-w-0 truncate text-muted ${wrap}`}>{status.checkReason}</span>;
  }
  return null;
}

function Bar({ status }: { status: PrinterStatus }) {
  const { t } = useLingui();
  if (status.bar === null || status.progress === null) return null;
  return (
    <ProgressBar
      value={status.progress}
      label={t`Progress`}
      overrun={status.bar === 'overrun'}
      paused={status.bar === 'paused'}
      {...(status.bar === 'overrun' ? { valueText: status.text } : {})}
    />
  );
}

/** A file on its way here from a distribution; the printer's state stays as it is (M15). */
function Getting({ printerId }: { printerId: string }) {
  const { t } = useLingui();
  const percent = receivingPercent(useReceiving()[printerId]);
  if (percent === null) return null;
  return (
    <span className="inline-flex items-center gap-1 text-meta text-muted">
      <Upload size={14} aria-hidden="true" />
      {t`Getting a file`}
      <span className="mono">{percent}</span>
    </span>
  );
}

/** The end time of a print on time, or how far past its estimate it has run. */
function Ends({
  status,
  printer,
  now,
}: {
  status: PrinterStatus;
  printer: PrinterView;
  now: Date;
}) {
  const time = useTimeText();
  if (status.overS !== null) {
    return (
      <span className="mono inline-flex items-center gap-1 text-check">
        <Time size={14} aria-hidden="true" />+{time.duration(status.overS)}
      </span>
    );
  }
  if (status.ends === null) return null;
  // The row is a link, so the mark of where the time comes from is no button of its own. When the
  // spool may run out before the end, that time goes under it: it is the sooner trip to the printer.
  return (
    <span className="inline-flex flex-col items-start gap-0.5">
      <span className="mono inline-flex items-center gap-1">
        {status.ends}
        <PrinterTimeSource printer={printer} interactive={false} />
      </span>
      {hasSpoolRunoutMark(printer) && (
        <span className="whitespace-nowrap text-meta">
          <SpoolRunoutMark printer={printer} now={now} />
        </span>
      )}
    </span>
  );
}

export interface SortControl {
  value: TableSort;
  onChange: (sort: TableSort) => void;
}

/** A column header that sorts the table: the sorted one says so and turns the order round. */
function SortHeader({
  column,
  label,
  sort,
  narrow,
}: {
  column: TableSortColumn;
  label: string;
  sort: SortControl;
  /** How the column behaves in a table that fits, while it is narrow. */
  narrow: Narrow;
}) {
  const current = parseSort(sort.value);
  const sorted = current.column === column;
  const Arrow = current.direction === 'asc' ? ArrowDown : ArrowUp;
  return (
    <th
      scope="col"
      {...(sorted ? { 'aria-sort': current.direction === 'asc' ? 'ascending' : 'descending' } : {})}
      {...narrow.data}
      className={`p-0 pr-3 text-left font-medium text-meta ${narrow.className}`}
    >
      <Button
        onPress={() =>
          sort.onChange(sorted && current.direction === 'asc' ? `${column}:desc` : `${column}:asc`)
        }
        className={`-ml-1 inline-flex min-h-11 cursor-pointer items-center gap-1 rounded-control border-0 bg-transparent px-1 text-meta outline-brass-hi hover:text-text data-[focus-visible]:outline-2 ${sorted ? 'font-semibold text-text' : 'font-medium text-muted'}`}
      >
        {label}
        {sorted && <Arrow size={14} aria-hidden="true" />}
      </Button>
    </th>
  );
}

export interface PrinterTableProps {
  /** The table's name: a place, or the farm for the one table. */
  label: string;
  printers: PrinterView[];
  now: Date;
  /** Where a printer stands: its cell ("B2") in a place's table, its place in the one table. */
  where: (printer: PrinterView) => string;
  whereColumn: 'cell' | 'place';
  /** Lets every header sort the table; a place's table has none. */
  sort?: SortControl;
  /** The tall table: a large picture of the plate or the printer first, the spool last. */
  tall?: boolean;
  /**
   * Fits the room it has instead of scrolling sideways, for a screen nobody scrolls, such as a
   * kiosk: narrower than the wide container width, it drops the place and the spool and wraps
   * long names, reasons and files. In the room of a phone even that does not fit, so there it
   * scrolls as any table does.
   */
  fit?: boolean;
}

/** A column's mark in a table that fits: whether it drops while the room is narrow. */
type Narrow = { data: { 'data-narrow-drop'?: true }; className: string };

/**
 * In a table that fits: what a column drops, and how its text wraps, while the room is narrow but
 * not a phone's. A name breaks between words, a file or a reason anywhere, as a slicer's file
 * name has no spaces.
 */
const NARROW = {
  drop: '@min-[26rem]:@max-wide:hidden',
  name: '@min-[26rem]:@max-wide:whitespace-normal @min-[26rem]:@max-wide:[overflow-wrap:break-word]',
  wrap: '@min-[26rem]:@max-wide:whitespace-normal @min-[26rem]:@max-wide:[overflow-wrap:anywhere]',
  flex: '@min-[26rem]:@max-wide:flex-wrap',
  progress: '@min-[26rem]:@max-wide:min-w-28',
  fixed:
    'min-w-[56rem] table-fixed @min-[26rem]:@max-wide:min-w-0 @min-[26rem]:@max-wide:table-auto',
  col: '@min-[26rem]:@max-wide:w-auto',
} as const;

/**
 * Printers as rows of a table on a wide screen: the name with its photo, where it stands, the state
 * with its reason, the progress, the end time and the file. The name is a link that covers its row.
 */
export function PrinterTable({
  label,
  printers,
  now,
  where,
  whereColumn,
  sort,
  tall = false,
  fit = false,
}: PrinterTableProps) {
  const search = useContext(ListSearchContext);
  const columns = useColumnTexts();
  const status = usePrinterStatus();
  const warningsOf = useWarningSummary();
  const headers: TableSortColumn[] = ['name', 'place', 'state', 'progress', 'ends', 'file'];
  const headerText = (column: TableSortColumn) =>
    column === 'place' && whereColumn === 'cell' ? columns.cell : columns[column];
  // The marks of a table that fits: the columns it drops while narrow, and the text it wraps.
  const drop = (column: 'spool' | TableSortColumn): Narrow =>
    fit && (column === 'place' || column === 'spool')
      ? { data: { 'data-narrow-drop': true }, className: NARROW.drop }
      : { data: {}, className: '' };
  const wrap = fit ? NARROW.wrap : '';
  // While narrow, a table that fits gives up its fixed columns and sizes them to what they hold.
  const fixed = fit ? NARROW.fixed : 'min-w-[56rem] table-fixed';
  const col = fit ? NARROW.col : '';
  return (
    <div className={`max-w-full overflow-x-auto ${fit ? '@container' : ''}`}>
      <table aria-label={label} className={`w-full border-collapse text-left ${tall ? '' : fixed}`}>
        {/* The tall table sizes its columns to what they hold, so its picture and spool fit too. */}
        {!tall && (
          <colgroup>
            <col className={`w-44 ${col}`} />
            <col className={`${whereColumn === 'cell' ? 'w-22' : 'w-44'} ${col}`} />
            <col className={`w-76 ${col}`} />
            <col className={`w-44 ${col}`} />
            <col className={`w-28 ${col}`} />
            <col />
          </colgroup>
        )}
        <thead>
          <tr className="border-rule border-b">
            {tall && (
              <th scope="col" className="p-0">
                <span className="sr-only">{columns.picture}</span>
              </th>
            )}
            {headers.map((column) =>
              sort === undefined ? (
                <th
                  key={column}
                  scope="col"
                  {...drop(column).data}
                  className={`h-11 p-0 pr-3 text-left font-medium text-meta text-muted ${drop(column).className}`}
                >
                  {headerText(column)}
                </th>
              ) : (
                <SortHeader
                  key={column}
                  column={column}
                  label={headerText(column)}
                  sort={sort}
                  narrow={drop(column)}
                />
              ),
            )}
            {tall && (
              <th
                scope="col"
                {...drop('spool').data}
                className={`h-11 p-0 pr-3 text-left font-medium text-meta text-muted ${drop('spool').className}`}
              >
                {columns.spool}
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {printers.map((printer) => {
            const state = status(printer, now);
            const warnings = warningsOf(printer);
            const outOfService = state.key === 'out_of_service';
            return (
              <tr
                key={printer.id}
                data-out-of-service={outOfService}
                className={`relative ${tall ? 'h-28' : 'h-11'} border-rule border-b hover:bg-surface-hover ${outOfService ? `${OUT_OF_SERVICE_TILE} text-muted` : ''}`}
              >
                {tall && (
                  <td className="min-w-27 py-2 pr-3">
                    <Photo printer={printer} size="size-24" />
                  </td>
                )}
                <td className="py-1.5 pr-3">
                  <span className="flex min-w-0 items-center gap-2">
                    {!tall && <Photo printer={printer} size="size-8" />}
                    <Link
                      to="/printers/$printerId"
                      params={{ printerId: printer.id }}
                      search={search}
                      className={`min-w-0 truncate font-semibold no-underline outline-brass-hi after:absolute after:inset-0 after:content-[''] ${fit ? NARROW.name : ''} ${outOfService ? 'text-muted' : 'text-text'}`}
                    >
                      {printer.name}
                    </Link>
                    <FilamentMark
                      printer={printer}
                      heads={tall ? 'all' : 'worst'}
                      className="relative z-10"
                    />
                    <ModeMark printer={printer} className="relative z-10" />
                  </span>
                </td>
                <td
                  {...drop('place').data}
                  className={`truncate pr-3 ${whereColumn === 'cell' ? 'mono' : ''} ${drop('place').className}`}
                >
                  {where(printer)}
                </td>
                <td className="pr-3">
                  <span className={`flex min-w-0 items-center gap-3 ${fit ? NARROW.flex : ''}`}>
                    <StatusMark
                      icon={state.look.icon}
                      tone={state.look.tone}
                      label={state.look.label}
                      className="shrink-0"
                    />
                    <Reason status={state} wrap={wrap} />
                    <RestartMark printer={printer} />
                    {warnings !== null && <WarningMark summary={warnings} />}
                  </span>
                </td>
                <td className={`pr-3 ${tall ? `min-w-44 ${fit ? NARROW.progress : ''}` : ''}`}>
                  <Getting printerId={printer.id} />
                  {state.bar !== null && (
                    <span className="flex items-center gap-2">
                      <span className="min-w-0 flex-1">
                        <Bar status={state} />
                      </span>
                      <span className="mono w-9 shrink-0 text-right text-meta text-muted">
                        {state.percent}
                      </span>
                    </span>
                  )}
                </td>
                <td className="pr-3">
                  <Ends status={state} printer={printer} now={now} />
                </td>
                <td
                  className={`text-muted ${tall ? 'min-w-40 pr-3 [overflow-wrap:anywhere]' : `truncate ${wrap}`}`}
                >
                  {state.file}
                </td>
                {tall && (
                  <td {...drop('spool').data} className={`pr-3 ${drop('spool').className}`}>
                    {(printer.tools ?? []).length === 0 ? (
                      <Holds held={printer} printerId={printer.id} />
                    ) : (
                      printer.tools?.map((held) => (
                        <span key={held.tool} className="flex min-w-0 items-baseline gap-2">
                          <span className="mono shrink-0 text-muted">T{held.tool}</span>
                          <Holds held={held} printerId={printer.id} />
                        </span>
                      ))
                    )}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** What a printer, or one of its tools, holds (untracked filament design 10.2), for a table cell. */
function Holds({
  held,
  printerId,
}: {
  held: Pick<PrinterView, 'spool' | 'untracked' | 'empty'>;
  printerId: string;
}) {
  const { t } = useLingui();
  const spoolTitle = useSpoolTitle();
  if (held.untracked != null) {
    return (
      <span className="text-muted">
        <Trans>not tracked</Trans>
      </span>
    );
  }
  if (held.empty != null) {
    return (
      <span className="text-muted">
        <Trans>empty</Trans>
      </span>
    );
  }
  if (held.spool === null) return null;
  const left = held.spool.remainingG === null ? null : Math.round(held.spool.remainingG);
  return (
    // The grams go under the name where the table has no room beside it.
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
      <span className="truncate">{spoolTitle(held.spool)}</span>
      {left !== null && (
        <span className="inline-flex shrink-0 items-center gap-1 text-muted">
          <span className="mono">{t`${left} g`}</span>
          <SpoolGramsSource spool={held.spool} printerId={printerId} />
        </span>
      )}
    </span>
  );
}

/**
 * Printers as a list of rows on a phone, in place of a table: the photo, the name and where it
 * stands, then the state, the progress and the end time, the bar, and the reason. Each row is the
 * link to its printer.
 */
export function PrinterRows({
  label,
  printers,
  now,
  where,
  tall = false,
}: {
  label: string;
  printers: PrinterView[];
  now: Date;
  where: (printer: PrinterView) => string;
  /** The tall table's rows: a large picture of the plate or the printer. */
  tall?: boolean;
}) {
  const status = usePrinterStatus();
  const warningsOf = useWarningSummary();
  return (
    <ul aria-label={label} className="m-0 flex list-none flex-col p-0">
      {printers.map((printer) => (
        <li key={printer.id} className="border-rule border-b">
          <PrinterRow
            printer={printer}
            status={status(printer, now)}
            warnings={warningsOf(printer)}
            where={where(printer)}
            now={now}
            tall={tall}
          />
        </li>
      ))}
    </ul>
  );
}

function PrinterRow({
  printer,
  status,
  warnings,
  where,
  now,
  tall,
}: {
  printer: PrinterView;
  status: PrinterStatus;
  warnings: WarningSummary | null;
  where: string;
  now: Date;
  tall: boolean;
}) {
  const search = useContext(ListSearchContext);
  const nameId = useId();
  const stateId = useId();
  const filamentWords = useFilamentWords()(printer);
  const outOfService = status.key === 'out_of_service';
  return (
    <Link
      to="/printers/$printerId"
      params={{ printerId: printer.id }}
      search={search}
      aria-labelledby={nameId}
      aria-describedby={stateId}
      data-out-of-service={outOfService}
      className={`flex min-w-0 items-start gap-3 py-3 no-underline outline-brass-hi ${outOfService ? `${OUT_OF_SERVICE_TILE} text-muted` : 'text-text'}`}
    >
      <Photo printer={printer} size={tall ? 'size-20' : 'size-10'} />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="@container/name flex min-w-0 items-baseline justify-between gap-3">
          <span className="flex min-w-0 items-center gap-2">
            <span id={nameId} className="truncate font-semibold text-label">
              {printer.name}
            </span>
            <FilamentMark printer={printer} heads="fold" />
          </span>
          <span className="shrink-0 text-meta text-muted">{where}</span>
        </span>
        <span className="flex min-w-0 items-center justify-between gap-3">
          <StatusMark icon={status.look.icon} tone={status.look.tone} label={status.look.label} />
          {(status.percent !== null || status.ends !== null || status.overS !== null) && (
            <span className="mono inline-flex shrink-0 items-center gap-2 text-meta text-muted">
              {status.percent}
              <Ends status={status} printer={printer} now={now} />
            </span>
          )}
        </span>
        <Getting printerId={printer.id} />
        <Bar status={status} />
        <Reason status={status} />
        <RestartMark printer={printer} />
        {warnings !== null && <WarningMark summary={warnings} />}
      </span>
      <span id={stateId} className="sr-only">
        {describedWith(status.text, warnings, status.filamentNote === null ? filamentWords : null)}
      </span>
    </Link>
  );
}
