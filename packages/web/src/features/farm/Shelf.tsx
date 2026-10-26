import { Trans } from '@lingui/react/macro';
import { type CSSProperties, Fragment, useId } from 'react';
import type { PrinterView } from '../../app/api.ts';
import { LastKnown } from '../../app/LastKnown.tsx';
import { PrinterTile } from './PrinterTile.tsx';
import { formatPosition, rowLabel } from './position.ts';
import { StateSummary } from './StateSummary.tsx';

export interface ShelfProps {
  printers: PrinterView[];
  now: Date;
  /** Offers "Set position" on unplaced printers; leave it out for users without `printers.manage`. */
  onSetPosition?: (printer: PrinterView) => void;
}

function cellKey(x: number, y: number): string {
  return `${x}:${y}`;
}

/**
 * The printers laid out as on the rack (spec 4.8): rows A, B, C… and columns 1, 2, 3…, with empty
 * slots shown. On a narrow screen the tiles flow in reading order and each keeps its label.
 */
function ShelfGrid({ placed, now }: { placed: PrinterView[]; now: Date }) {
  const byCell = new Map<string, PrinterView[]>();
  let columns = 0;
  let rows = 0;
  for (const printer of placed) {
    if (printer.grid === null) continue;
    columns = Math.max(columns, printer.grid.x + 1);
    rows = Math.max(rows, printer.grid.y + 1);
    const key = cellKey(printer.grid.x, printer.grid.y);
    byCell.set(key, [...(byCell.get(key) ?? []), printer]);
  }
  const xs = Array.from({ length: columns }, (_, x) => x);
  const ys = Array.from({ length: rows }, (_, y) => y);
  return (
    <div
      style={{ '--columns': columns } as CSSProperties}
      className="grid grid-cols-1 gap-2.5 min-[521px]:grid-cols-2 min-[901px]:grid-cols-[20px_repeat(var(--columns),minmax(0,1fr))]"
    >
      <span aria-hidden="true" className="hidden min-[901px]:block" />
      {xs.map((x) => (
        <span
          key={`column-${x}`}
          aria-hidden="true"
          className="mono hidden text-center text-[12px] text-faint min-[901px]:block"
        >
          {x + 1}
        </span>
      ))}
      {ys.map((y) => (
        <Fragment key={`row-${y}`}>
          <span
            aria-hidden="true"
            className="mono hidden items-center justify-center text-[12px] text-faint min-[901px]:flex"
          >
            {rowLabel(y)}
          </span>
          {xs.map((x) => {
            const here = byCell.get(cellKey(x, y)) ?? [];
            if (here.length === 0) {
              return (
                <div
                  key={cellKey(x, y)}
                  className="hidden min-h-[156px] flex-col items-center justify-center gap-1 rounded-nested border border-[#343841] border-dashed text-faint min-[901px]:flex"
                >
                  <span className="mono text-[12px]">{formatPosition({ x, y })}</span>
                  <span>
                    <Trans>Empty slot</Trans>
                  </span>
                </div>
              );
            }
            // Two printers given the same slot by mistake share it rather than one hiding the other.
            return (
              <div key={cellKey(x, y)} className="flex min-w-0 flex-col gap-2.5">
                {here.map((printer) => (
                  <PrinterTile key={printer.id} printer={printer} now={now} />
                ))}
              </div>
            );
          })}
        </Fragment>
      ))}
    </div>
  );
}

export function Shelf({ printers, now, onSetPosition }: ShelfProps) {
  const shelfId = useId();
  const unplacedId = useId();
  const placed = printers.filter((printer) => printer.grid !== null);
  const unplaced = printers
    .filter((printer) => printer.grid === null)
    .sort((a, b) => a.name.localeCompare(b.name));

  return (
    <LastKnown innerClassName="flex flex-col gap-4">
      <section
        aria-labelledby={shelfId}
        className="panel flex flex-col gap-3 px-3 pt-4 pb-[18px] desk:px-4"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2 px-1">
          <div className="flex flex-wrap items-baseline gap-3">
            <h2 id={shelfId} className="m-0 font-semibold text-[16px]">
              <Trans>Shelf</Trans>
            </h2>
            <span className="text-cap text-muted">
              <Trans>Laid out as on the rack</Trans>
            </span>
          </div>
          <StateSummary printers={printers} />
        </div>
        {placed.length > 0 ? (
          <ShelfGrid placed={placed} now={now} />
        ) : (
          <p className="well m-0 px-4 py-3.5 text-muted">
            {onSetPosition === undefined ? (
              <Trans>No printer has a place on the shelf yet.</Trans>
            ) : (
              <Trans>
                No printer has a place on the shelf yet. Set a position, such as B3 for row B,
                column 3, and the printer appears here.
              </Trans>
            )}
          </p>
        )}
      </section>

      {unplaced.length > 0 && (
        <section
          aria-labelledby={unplacedId}
          className="panel flex flex-col gap-3 px-3 pt-4 pb-[18px] desk:px-4"
        >
          <div className="flex flex-wrap items-baseline gap-3 px-1">
            <h2 id={unplacedId} className="m-0 font-semibold text-[16px]">
              <Trans>Not on the shelf yet</Trans>{' '}
              <span className="mono font-normal text-muted">{unplaced.length}</span>
            </h2>
            <span className="text-cap text-muted">
              <Trans>Printers without a shelf position</Trans>
            </span>
          </div>
          <div className="grid grid-cols-1 gap-2.5 min-[521px]:grid-cols-[repeat(auto-fill,minmax(220px,1fr))]">
            {unplaced.map((printer) => (
              <PrinterTile
                key={printer.id}
                printer={printer}
                now={now}
                {...(onSetPosition === undefined ? {} : { onSetPosition })}
              />
            ))}
          </div>
        </section>
      )}
    </LastKnown>
  );
}
