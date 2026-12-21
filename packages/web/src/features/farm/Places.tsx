import { ChevronDown, Location as LocationIcon } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import {
  type DisplayStyle,
  TABLE_SORT_COLUMNS,
  type TableSort,
  type TableSortColumn,
} from '@plastic-barrel/core';
import { useQuery } from '@tanstack/react-query';
import {
  type CSSProperties,
  Fragment,
  type ReactNode,
  useDeferredValue,
  useId,
  useState,
} from 'react';
import { Button as AriaButton, Heading } from 'react-aria-components';
import { type Place, type PrinterView, useApi } from '../../app/api.ts';
import type { Device } from '../../app/device.ts';
import { locationsQuery } from '../../app/locations.ts';
import { modelsQuery, profilesQuery } from '../../app/models.ts';
import { Button } from '../../ui/Button.tsx';
import { InGroupContext } from '../../ui/FieldLabel.tsx';
import { Section } from '../../ui/Section.tsx';
import { Select } from '../../ui/Select.tsx';
import { type FarmDisplay, startsOpen, useColumnTexts } from './display.ts';
import { inCellOrder, placeGrids } from './farmOrder.ts';
import {
  CameraCard,
  LARGE_HEIGHT,
  LargeCard,
  Legend,
  SMALL_HEIGHT,
  SmallCard,
} from './PrinterCards.tsx';
import { PrinterRows, PrinterTable, type SortControl } from './PrinterTables.tsx';
import { PrinterTile, TILE_HEIGHT } from './PrinterTile.tsx';
import { placeText, rowLabel, shortCell } from './position.ts';
import { StyleMenu } from './StyleMenu.tsx';
import { parseSort, sortPrinters } from './tableSort.ts';

/** How a block is drawn: a place's kind, or the printers that have no place. */
export type BlockKind = Place['kind'] | 'unplaced';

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

/** The furniture styles: the size of a cell decides the grid. */
export type CellSize = 'cards' | 'large' | 'small';

/**
 * The grid of each size, written out whole so Tailwind finds the classes. Below the wide layout
 * (`narrow`) cards sit as many side by side as fit at 15rem each, large cards one per row and small
 * cards two per row. On a wide screen a cell keeps its size, and the row labels their column.
 */
const SIZES: Record<
  CellSize,
  {
    narrow: string;
    /** Columns of printers without a place, and a width as wide as all of them in one row. */
    unplaced: string;
    labelled: string;
    unlabelled: string;
    empty: string;
  }
> = {
  cards: {
    narrow: 'gap-2 grid-cols-[repeat(auto-fill,minmax(15rem,1fr))]',
    unplaced:
      'desk:grid-cols-[repeat(auto-fill,16rem)] desk:w-[calc(var(--count)_*_16.5rem_-_0.5rem)]',
    labelled: 'desk:grid-cols-[1.75rem_repeat(var(--columns),minmax(12rem,16rem))]',
    unlabelled: 'desk:grid-cols-[repeat(var(--columns),minmax(12rem,16rem))]',
    empty: TILE_HEIGHT,
  },
  large: {
    narrow: 'gap-2 grid-cols-1',
    unplaced:
      'desk:grid-cols-[repeat(auto-fill,17.5rem)] desk:w-[calc(var(--count)_*_18rem_-_0.5rem)]',
    labelled: 'desk:grid-cols-[1.75rem_repeat(var(--columns),minmax(14rem,17.5rem))]',
    unlabelled: 'desk:grid-cols-[repeat(var(--columns),minmax(14rem,17.5rem))]',
    empty: LARGE_HEIGHT,
  },
  small: {
    narrow: 'gap-1.5 grid-cols-2',
    unplaced:
      'desk:grid-cols-[repeat(auto-fill,8.5rem)] desk:w-[calc(var(--count)_*_9rem_-_0.5rem)]',
    labelled: 'desk:grid-cols-[1.25rem_repeat(var(--columns),8.5rem)]',
    unlabelled: 'desk:grid-cols-[repeat(var(--columns),8.5rem)]',
    empty: SMALL_HEIGHT,
  },
};

export interface PlaceCellsProps {
  kind: BlockKind;
  rows: number;
  columns: number;
  printers: PrinterView[];
  /** Draws one printer in its cell. */
  renderPrinter: (printer: PrinterView) => ReactNode;
  /** Draws a cell around its content; a plain box by default. */
  renderCell?: (slot: CellSlot) => ReactNode;
  /** The size of a cell; today's cards by default. */
  size?: CellSize;
}

/** The cells of a place drawn as its furniture on a wide screen, and as a plain list on a phone. */
export function PlaceCells({
  kind,
  rows,
  columns,
  printers,
  renderPrinter,
  renderCell = plainCell,
  size = 'cards',
}: PlaceCellsProps) {
  const grid = SIZES[size];
  if (kind === 'unplaced') {
    return (
      // As wide as one row of them, so they line up side by side until the page is narrower.
      <div
        style={{ '--count': printers.length } as CSSProperties}
        className={`grid ${grid.narrow} desk:max-w-full desk:gap-2 ${grid.unplaced}`}
      >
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
        className={`grid ${grid.narrow} desk:w-fit desk:max-w-full desk:gap-0 desk:border-furniture ${
          labelled ? grid.labelled : grid.unlabelled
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
                        <div aria-hidden="true" className={grid.empty} />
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

interface BlockProps {
  title: string;
  kind: BlockKind;
  rows: number;
  columns: number;
  printers: PrinterView[];
  now: Date;
  needsYou: ReadonlySet<string>;
  style: Exclude<DisplayStyle, 'table' | 'tallTable'>;
  device: Device;
  initiallyOpen: boolean;
  /** Each printer's model name, for large cards. */
  models: ReadonlyMap<string, string>;
  /** Under a location heading the place's own heading is one level lower. */
  nested?: boolean;
  /** Its table fits the room it has (`PrinterTable`'s `fit`). */
  fit: boolean;
}

/**
 * One place under the name its owner gave it, drawn in the page's style. Its heading folds it to
 * one line with how many printers it holds and how many need you; the setting decides whether it
 * starts open, and a fold by hand lasts until the page is loaded again. On a phone that line is
 * the place's whole heading.
 */
function PlaceBlock(props: BlockProps) {
  const { t } = useLingui();
  const { title, printers, needsYou, style, device, now } = props;
  const bodyId = useId();
  const [open, setOpen] = useState(props.initiallyOpen);
  // The heading turns at once; the printers follow in a render that a tap or a scroll can
  // interrupt. Sixty tiles drawn in the tap's own frame kept a phone from answering for 400 ms.
  const bodyShown = useDeferredValue(open);
  const count = printers.length;
  const waiting = printers.filter((printer) => needsYou.has(printer.id)).length;
  const printersText = t({ message: plural(count, { one: '# printer', other: '# printers' }) });
  const needsText = t({ message: plural(waiting, { one: '# needs you', other: '# need you' }) });
  const summary =
    waiting === 0 ? t`${title} · ${printersText}` : t`${title} · ${printersText}, ${needsText}`;
  const toggle = () => setOpen((previous) => !previous);

  let body: ReactNode;
  if (style === 'tablePlaces') {
    const where = (printer: PrinterView) =>
      printer.place === null
        ? ''
        : shortCell({ rows: props.rows, columns: props.columns }, printer.place);
    const rows = inCellOrder(printers);
    body =
      device === 'computer' ? (
        <PrinterTable
          label={title}
          printers={rows}
          now={now}
          where={where}
          whereColumn="cell"
          fit={props.fit}
        />
      ) : (
        <PrinterRows label={title} printers={rows} now={now} where={where} />
      );
  } else if (style === 'cameras') {
    // Too large for a rack's shape: the cells' order, at most two tiles side by side (12.4be).
    body = (
      <div className="grid grid-cols-1 gap-4 desk:grid-cols-[repeat(auto-fill,minmax(min(100%,max(34rem,40%)),1fr))]">
        {inCellOrder(printers).map((printer) => (
          <CameraCard key={printer.id} printer={printer} now={now} />
        ))}
      </div>
    );
  } else {
    body = (
      <PlaceCells
        kind={props.kind}
        rows={props.rows}
        columns={props.columns}
        printers={printers}
        size={style}
        renderPrinter={(printer) =>
          style === 'large' ? (
            <LargeCard
              printer={printer}
              now={now}
              model={
                printer.profileId === null ? null : (props.models.get(printer.profileId) ?? null)
              }
            />
          ) : style === 'small' ? (
            <SmallCard printer={printer} now={now} />
          ) : (
            <PrinterTile printer={printer} now={now} />
          )
        }
      />
    );
  }

  return (
    <section
      aria-label={title}
      className={`flex min-w-0 max-w-full flex-col ${device === 'computer' ? 'gap-2' : 'gap-3'} ${style === 'tablePlaces' || style === 'cameras' ? 'w-full' : ''}`}
    >
      {device === 'computer' ? (
        <Heading level={props.nested ? 4 : 3} className="m-0 font-semibold text-label">
          <AriaButton
            aria-expanded={open}
            aria-controls={bodyId}
            onPress={toggle}
            className="-ml-1 inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-control border-0 bg-transparent px-1 text-left font-semibold text-label text-text outline-brass-hi data-[focus-visible]:outline-2"
          >
            <ChevronDown
              size={16}
              aria-hidden="true"
              className={`shrink-0 text-muted ${open ? '' : '-rotate-90'}`}
            />
            {open ? (
              <span>
                {title}
                {style === 'tablePlaces' && (
                  <span className="mono font-normal text-meta text-muted"> {count}</span>
                )}
              </span>
            ) : (
              <span>{summary}</span>
            )}
          </AriaButton>
        </Heading>
      ) : (
        <AriaButton
          aria-expanded={open}
          aria-controls={bodyId}
          onPress={toggle}
          className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 border-0 border-rule border-b bg-transparent px-0 text-left font-medium text-text outline-brass-hi data-[focus-visible]:outline-2"
        >
          <span className="min-w-0">{summary}</span>
          <ChevronDown
            size={16}
            aria-hidden="true"
            className={`shrink-0 text-muted ${open ? 'rotate-180' : ''}`}
          />
        </AriaButton>
      )}
      <div id={bodyId} hidden={!open}>
        {open && bodyShown && body}
      </div>
    </section>
  );
}

/** The model name of each printer profile, for the large cards; loaded only for them. */
function useModelNames(enabled: boolean): ReadonlyMap<string, string> {
  const api = useApi();
  const models = useQuery({ ...modelsQuery(api), enabled });
  const profiles = useQuery({ ...profilesQuery(api), enabled });
  const names = new Map((models.data ?? []).map((model) => [model.id, model.name]));
  return new Map(
    (profiles.data ?? []).flatMap((profile) => {
      const name = names.get(profile.modelId);
      return name === undefined ? [] : [[profile.id, name] as const];
    }),
  );
}

function SortSelect({ sort }: { sort: SortControl }) {
  const { t } = useLingui();
  const columns = useColumnTexts();
  const label = (column: TableSortColumn) => (column === 'name' ? t`Name` : columns[column]);
  // A control of the list under it rather than a setting of its own, so its label stays small.
  return (
    <InGroupContext.Provider value={true}>
      <Select
        label={t`Sort by`}
        value={parseSort(sort.value).column}
        onChange={(column) => sort.onChange(`${column as TableSortColumn}:asc`)}
        options={TABLE_SORT_COLUMNS.map((column) => ({ id: column, label: label(column) }))}
        className="justify-between"
      />
    </InGroupContext.Provider>
  );
}

export interface PlacesProps {
  printers: PrinterView[];
  /** The farm's places in their order; may be empty while they load. */
  places: Place[];
  now: Date;
  /** The printers on the "Needs you" list, counted in each place's folded line. */
  needsYou: ReadonlySet<string>;
  /** How the person sees the page on this device (spec 4.1.10). */
  display: FarmDisplay;
  /**
   * The person chose another style with the button beside the heading. Without it there is no
   * button: a kiosk's style is set for it (kiosk design, section 7).
   */
  onStyleChange?: (style: DisplayStyle) => void;
  /** The person sorted the one table by another column or direction; without it the sort stays. */
  onSortChange?: (sort: TableSort) => void;
  /** The farm page's filters; without them the places show every printer they are given. */
  filters?: PlacesFilters | undefined;
  /**
   * Tables fit the room they have instead of scrolling sideways (`PrinterTable`'s `fit`), for a
   * screen nobody scrolls, such as a kiosk.
   */
  fitTables?: boolean;
  /** The heading is for a screen reader only, and no rule runs above it: the page says what it is. */
  titleHidden?: boolean;
}

/** What the places section shows of the farm page's filters (farm filters spec 3). */
export interface PlacesFilters {
  /** The "Filters" button, beside the style menu. */
  button: ReactNode;
  /** The filters in use, under the heading. */
  chips: ReactNode;
  /** Whether any filter is in use: places without a printer then stay out. */
  active: boolean;
  /** Every printer of the farm, for "Places 6 of 60". */
  total: number;
  onClear: () => void;
}

/**
 * Where the printers stand, in the style the person chose for this device: one block per place,
 * drawn like its furniture or as a table, then the unplaced ones; or one table of every printer.
 */
export function Places({
  printers,
  places,
  now,
  needsYou,
  display,
  onStyleChange,
  onSortChange,
  filters,
  fitTables = false,
  titleHidden = false,
}: PlacesProps) {
  const { t } = useLingui();
  const { style, device } = display;
  const models = useModelNames(style === 'large');
  const placed = printers.filter((printer) => printer.place !== null);
  const unplaced = printers
    .filter((printer) => printer.place === null)
    .sort((a, b) => a.name.localeCompare(b.name));
  const filtering = filters?.active === true;
  // While a filter is on, a place with no printer that passes it is left out (spec {3.5}).
  const grids = placeGrids(places, placed).filter(
    (grid) => !filtering || placed.some((printer) => printer.place?.id === grid.id),
  );
  const unplacedText = t`Unplaced`;
  const locations = useQuery(locationsQuery(useApi())).data ?? [];

  let content: ReactNode;
  if (style === 'table' || style === 'tallTable') {
    const tall = style === 'tallTable';
    const order = new Map(grids.map((grid, index) => [grid.id, index]));
    const rows = sortPrinters(printers, display.sort, order, now);
    const sort: SortControl = { value: display.sort, onChange: onSortChange ?? (() => {}) };
    const where = (printer: PrinterView) => placeText(printer.place, grids) ?? unplacedText;
    content =
      device === 'computer' ? (
        <PrinterTable
          label={t`Printers`}
          printers={rows}
          now={now}
          where={where}
          whereColumn="place"
          sort={sort}
          tall={tall}
          fit={fitTables}
        />
      ) : (
        <div className="flex flex-col gap-2">
          <SortSelect sort={sort} />
          <PrinterRows label={t`Printers`} printers={rows} now={now} where={where} tall={tall} />
        </div>
      );
  } else {
    const blocks = [
      ...grids.map((grid) => ({
        ...grid,
        printers: placed.filter((printer) => printer.place?.id === grid.id),
      })),
      ...(unplaced.length > 0
        ? [
            {
              id: 'unplaced',
              name: unplacedText,
              kind: 'unplaced' as const,
              rows: 1,
              columns: unplaced.length,
              printers: unplaced,
            },
          ]
        : []),
    ];
    const layout =
      style === 'tablePlaces' || style === 'cameras'
        ? 'flex flex-col gap-4 desk:gap-6'
        : style === 'small'
          ? 'flex flex-col gap-4 desk:flex-row desk:flex-wrap desk:items-start desk:gap-x-8 desk:gap-y-6'
          : 'flex flex-col gap-4 desk:flex-row desk:flex-wrap desk:items-start desk:gap-x-12 desk:gap-y-8';
    const drawn = (list: typeof blocks, nested: boolean) => (
      <div data-style={style} className={layout}>
        {list.map((block) => (
          <PlaceBlock
            // A new setting, or another kind of screen, opens the places the way it says.
            key={`${block.id}:${device}:${display.places}`}
            title={block.name}
            kind={block.kind}
            rows={block.rows}
            columns={block.columns}
            printers={block.printers}
            now={now}
            needsYou={needsYou}
            style={style}
            device={device}
            initiallyOpen={startsOpen(display.places, blocks.indexOf(block))}
            models={models}
            nested={nested}
            fit={fitTables}
          />
        ))}
      </div>
    );
    if (locations.length < 2) {
      content = drawn(blocks, false);
    } else {
      // With two locations or more the places fold under their location (plan Task 0.4).
      const defaultId = locations.find((location) => location.isDefault)?.id;
      const locationOf = (block: (typeof blocks)[number]) =>
        block.kind === 'unplaced'
          ? defaultId
          : places.find((place) => place.id === block.id)?.locationId;
      content = (
        <div className="flex flex-col gap-6">
          {locations.map((location) => {
            const own = blocks.filter((block) => locationOf(block) === location.id);
            if (own.length === 0) return null;
            return (
              <section
                key={location.id}
                aria-label={location.name}
                className="flex min-w-0 flex-col gap-3"
              >
                <h3 className="m-0 flex flex-wrap items-baseline gap-2 font-semibold text-label">
                  <LocationIcon size={16} aria-hidden="true" className="self-center text-brass" />
                  {location.name}
                  {location.timeZone !== null && (
                    <span className="font-normal text-meta text-muted">{location.timeZone}</span>
                  )}
                </h3>
                {drawn(own, true)}
              </section>
            );
          })}
        </div>
      );
    }
  }

  const aside =
    filters === undefined && onStyleChange === undefined ? undefined : (
      <div className="flex flex-wrap items-center gap-2">
        {filters?.button}
        {onStyleChange !== undefined && (
          <StyleMenu style={style} device={device} onChange={onStyleChange} />
        )}
      </div>
    );
  return (
    <Section
      title={
        filtering ? (
          <span className="inline-flex flex-wrap items-baseline gap-x-2">
            {t`Places`}
            <span className="font-normal text-body text-muted">
              {t({
                context: 'printers shown of all',
                message: `${printers.length} of ${filters.total}`,
              })}
            </span>
          </span>
        ) : (
          t`Places`
        )
      }
      aside={aside}
      titleHidden={titleHidden}
      divider={!titleHidden}
    >
      {filters?.chips}
      {filtering && printers.length === 0 ? (
        <div className="flex flex-col items-start gap-2">
          <p className="m-0 text-muted">{t`No printer fits these filters.`}</p>
          <Button variant="plain" onPress={filters.onClear}>
            {t`Clear filters`}
          </Button>
        </div>
      ) : (
        <>
          {style === 'small' && <Legend printers={printers} now={now} />}
          {style === 'table' || style === 'tallTable' ? (
            <div data-style={style}>{content}</div>
          ) : (
            content
          )}
        </>
      )}
    </Section>
  );
}
