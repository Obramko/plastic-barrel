import { ChevronDown } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import { type CSSProperties, Fragment, type ReactNode, useId, useState } from 'react';
import { Button } from 'react-aria-components';
import type { Place, PrinterView } from '../../app/api.ts';
import { Section } from '../../ui/Section.tsx';
import { PrinterTile, TILE_HEIGHT } from './PrinterTile.tsx';
import { rowLabel } from './position.ts';

/** How a block is drawn: a place's kind, or the printers that have no place. */
export type BlockKind = Place['kind'] | 'unplaced';

/** What a place block needs: its name, kind and size. */
export type PlaceGrid = Pick<Place, 'id' | 'name' | 'kind' | 'rows' | 'columns'>;

/**
 * The places to draw, in their order. A printer's place that the list does not have yet (it is still
 * loading) is drawn from the printer's own place, as a rack as large as its printers need.
 */
export function placeGrids(places: Place[], placed: PrinterView[]): PlaceGrid[] {
  const grids = new Map<string, PlaceGrid>(places.map((place) => [place.id, place]));
  const listed = new Set(grids.keys());
  for (const { place } of placed) {
    if (place === null || listed.has(place.id)) continue;
    const known = grids.get(place.id);
    grids.set(place.id, {
      id: place.id,
      name: place.name,
      kind: 'rack',
      rows: Math.max(known?.rows ?? 1, place.row + 1),
      columns: Math.max(known?.columns ?? 1, place.column + 1),
    });
  }
  return [...grids.values()];
}

/** Edge classes per kind, written out whole so Tailwind finds them. */
const EDGES = {
  table: {
    base: 'desk:p-1.5',
    top: 'desk:border-t-[3px] desk:pt-3',
    bottom: 'desk:border-b-[3px] desk:pb-3',
    left: 'desk:border-l-[3px] desk:pl-3',
    right: 'desk:border-r-[3px] desk:pr-3',
    topLeft: 'desk:rounded-tl-[1.25rem]',
    topRight: 'desk:rounded-tr-[1.25rem]',
    bottomLeft: 'desk:rounded-bl-[1.25rem]',
    bottomRight: 'desk:rounded-br-[1.25rem]',
  },
  floor: {
    base: 'desk:border-dashed desk:p-1.5',
    top: 'desk:border-t-2 desk:pt-3',
    bottom: 'desk:border-b-2 desk:pb-3',
    left: 'desk:border-l-2 desk:pl-3',
    right: 'desk:border-r-2 desk:pr-3',
    topLeft: 'desk:rounded-tl-control',
    topRight: 'desk:rounded-tr-control',
    bottomLeft: 'desk:rounded-bl-control',
    bottomRight: 'desk:rounded-br-control',
  },
} as const;

/**
 * The furniture edges of one cell on a wide screen. Cells touch, so their edges join into the
 * outline of the whole place: rack uprights and a board under every level, a table's rounded edge,
 * a dashed marking on the floor.
 */
function cellEdges(
  kind: Place['kind'],
  row: number,
  column: number,
  rows: number,
  columns: number,
) {
  const first = column === 0;
  const last = column === columns - 1;
  const top = row === 0;
  const bottom = row === rows - 1;
  if (kind === 'rack') {
    return [
      'desk:border-b-[3px] desk:px-1.5 desk:pt-2 desk:pb-1.5',
      first ? 'desk:border-l-[3px]' : '',
      last ? 'desk:border-r-[3px]' : '',
    ].join(' ');
  }
  const edges = EDGES[kind];
  return [
    edges.base,
    top ? edges.top : '',
    bottom ? edges.bottom : '',
    first ? edges.left : '',
    last ? edges.right : '',
    top && first ? edges.topLeft : '',
    top && last ? edges.topRight : '',
    bottom && first ? edges.bottomLeft : '',
    bottom && last ? edges.bottomRight : '',
  ].join(' ');
}

interface BlockProps {
  title: string;
  kind: BlockKind;
  rows: number;
  columns: number;
  printers: PrinterView[];
  now: Date;
  needsYou: ReadonlySet<string>;
}

/** One cell of a place as `PlaceCells` lays it out; a caller may draw it, such as a drop target. */
export interface CellSlot {
  row: number;
  column: number;
  /** The printers standing here; the server keeps it to one. */
  printers: PrinterView[];
  className: string;
  style: CSSProperties;
  children: ReactNode;
}

function plainCell({ row, column, className, style, children }: CellSlot) {
  return (
    <div data-cell={`${row}:${column}`} style={style} className={className}>
      {children}
    </div>
  );
}

export interface PlaceCellsProps {
  kind: BlockKind;
  rows: number;
  columns: number;
  printers: PrinterView[];
  /** Draws one printer in its cell. */
  renderPrinter: (printer: PrinterView) => ReactNode;
  /** Draws a cell around its content; a plain box by default. */
  renderCell?: (slot: CellSlot) => ReactNode;
}

/**
 * Below the wide layout, as many tiles side by side as fit at 15rem each: one on a phone, two on a
 * small tablet. A narrower tile would cut its name and state short beside the photo.
 */
const NARROW_COLUMNS = 'grid-cols-[repeat(auto-fill,minmax(15rem,1fr))]';

/** The cells of a place drawn as its furniture on a wide screen, and as a plain list on a phone. */
export function PlaceCells({
  kind,
  rows,
  columns,
  printers,
  renderPrinter,
  renderCell = plainCell,
}: PlaceCellsProps) {
  if (kind === 'unplaced') {
    return (
      <div className={`grid gap-2 ${NARROW_COLUMNS} desk:grid-cols-[repeat(auto-fill,16rem)]`}>
        {printers.map((printer) => (
          <Fragment key={printer.id}>{renderPrinter(printer)}</Fragment>
        ))}
      </div>
    );
  }

  const labelled = rows > 1;
  const byCell = new Map<string, PrinterView[]>();
  for (const printer of printers) {
    if (printer.place === null) continue;
    const key = `${printer.place.row}:${printer.place.column}`;
    byCell.set(key, [...(byCell.get(key) ?? []), printer]);
  }
  const ys = Array.from({ length: rows }, (_, y) => y);
  const xs = Array.from({ length: columns }, (_, x) => x);
  const offset = labelled ? 2 : 1;

  return (
    <div className="max-w-full overflow-x-auto">
      <div
        data-kind={kind}
        style={{ '--columns': columns } as CSSProperties}
        className={`grid gap-2 ${NARROW_COLUMNS} desk:w-fit desk:max-w-full desk:gap-0 desk:border-furniture ${
          labelled
            ? 'desk:grid-cols-[1.75rem_repeat(var(--columns),minmax(12rem,16rem))]'
            : 'desk:grid-cols-[repeat(var(--columns),minmax(12rem,16rem))]'
        }`}
      >
        {ys.map((y) => (
          <Fragment key={y}>
            {labelled && (
              <span
                data-row-label
                aria-hidden="true"
                style={{ '--r': y + 1 } as CSSProperties}
                className="mono hidden items-center text-meta text-muted desk:flex desk:[grid-column:1] desk:[grid-row:var(--r)]"
              >
                {rowLabel(y)}
              </span>
            )}
            {xs.map((x) => {
              const here = byCell.get(`${y}:${x}`) ?? [];
              return (
                <Fragment key={x}>
                  {renderCell({
                    row: y,
                    column: x,
                    printers: here,
                    style: { '--r': y + 1, '--c': x + offset } as CSSProperties,
                    className: `min-w-0 border-furniture desk:[grid-column:var(--c)] desk:[grid-row:var(--r)] ${
                      here.length === 0 ? 'hidden desk:block' : 'flex flex-col gap-2'
                    } ${cellEdges(kind, y, x, rows, columns)}`,
                    children:
                      here.length === 0 ? (
                        <div aria-hidden="true" className={TILE_HEIGHT} />
                      ) : (
                        // The server keeps cells unique; should two printers still share one, both show.
                        here.map((printer) => (
                          <Fragment key={printer.id}>{renderPrinter(printer)}</Fragment>
                        ))
                      ),
                  })}
                </Fragment>
              );
            })}
          </Fragment>
        ))}
      </div>
    </div>
  );
}

/**
 * One place under the name its owner gave it. On a phone it starts collapsed to one line with how many
 * printers it holds and how many need you; on a wide screen it is always open.
 */
function PlaceBlock(props: BlockProps) {
  const { t } = useLingui();
  const { title, printers, needsYou } = props;
  const titleId = useId();
  const bodyId = useId();
  const [open, setOpen] = useState(false);
  const count = printers.length;
  const waiting = printers.filter((printer) => needsYou.has(printer.id)).length;
  const printersText = t({ message: plural(count, { one: '# printer', other: '# printers' }) });
  const needsText = t({ message: plural(waiting, { one: '# needs you', other: '# need you' }) });
  const summary =
    waiting === 0 ? t`${title} · ${printersText}` : t`${title} · ${printersText}, ${needsText}`;

  return (
    <section aria-labelledby={titleId} className="flex min-w-0 max-w-full flex-col gap-3">
      <h3 id={titleId} className="m-0 hidden font-semibold text-label desk:block">
        {title}
      </h3>
      <Button
        aria-expanded={open}
        aria-controls={bodyId}
        onPress={() => setOpen((previous) => !previous)}
        className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 border-0 border-rule border-b bg-transparent px-0 text-left font-medium text-text outline-brass-hi data-[focus-visible]:outline-2 desk:hidden"
      >
        <span className="min-w-0">{summary}</span>
        <ChevronDown
          size={16}
          aria-hidden="true"
          className={`shrink-0 text-muted ${open ? 'rotate-180' : ''}`}
        />
      </Button>
      <div id={bodyId} className={open ? 'block' : 'hidden desk:block'}>
        <PlaceCells
          kind={props.kind}
          rows={props.rows}
          columns={props.columns}
          printers={printers}
          renderPrinter={(printer) => <PrinterTile printer={printer} now={props.now} />}
        />
      </div>
    </section>
  );
}

export interface PlacesProps {
  printers: PrinterView[];
  /** The farm's places in their order; may be empty while they load. */
  places: Place[];
  now: Date;
  /** The printers on the "Needs you" list, counted in each place's summary on a phone. */
  needsYou: ReadonlySet<string>;
}

/** Where the printers stand: one block per place, drawn like its furniture, then the unplaced ones. */
export function Places({ printers, places, now, needsYou }: PlacesProps) {
  const { t } = useLingui();
  const placed = printers.filter((printer) => printer.place !== null);
  const unplaced = printers
    .filter((printer) => printer.place === null)
    .sort((a, b) => a.name.localeCompare(b.name));
  const grids = placeGrids(places, placed);

  return (
    <Section title={t`Places`}>
      <div className="flex flex-col gap-4 desk:flex-row desk:flex-wrap desk:items-start desk:gap-x-12 desk:gap-y-8">
        {grids.map((grid) => (
          <PlaceBlock
            key={grid.id}
            title={grid.name}
            kind={grid.kind}
            rows={grid.rows}
            columns={grid.columns}
            printers={placed.filter((printer) => printer.place?.id === grid.id)}
            now={now}
            needsYou={needsYou}
          />
        ))}
        {unplaced.length > 0 && (
          <PlaceBlock
            title={t`Unplaced`}
            kind="unplaced"
            rows={1}
            columns={unplaced.length}
            printers={unplaced}
            now={now}
            needsYou={needsYou}
          />
        )}
      </div>
    </Section>
  );
}
