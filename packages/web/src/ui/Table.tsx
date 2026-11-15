import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import type { ReactNode } from 'react';
import { Button as AriaButton } from 'react-aria-components';
import { useDevice } from '../app/device.ts';
import { Button } from './Button.tsx';

export type SortDirection = 'asc' | 'desc';

export interface TableSort {
  column: string;
  direction: SortDirection;
}

export interface TableColumn<Row> {
  id: string;
  header: string;
  cell: (row: Row) => ReactNode;
  /** The cell on the phone's second line, where no header stands above it; `cell` by default. */
  phoneCell?: (row: Row) => ReactNode;
  /** Numbers: right-aligned in `mono`. */
  numeric?: boolean;
  /** Its header sorts the table. */
  sortable?: boolean;
  /** The way a first press sorts it; ascending unless newest or largest first reads better. */
  firstDirection?: SortDirection;
  /** Left out of the phone's two-line card, where the first line already says it. */
  hideOnPhone?: boolean;
  /** Layout only, such as a width. */
  className?: string;
}

export interface TableProps<Row> {
  /** Names the table for screen readers. */
  label: string;
  columns: readonly TableColumn<Row>[];
  rows: readonly Row[];
  rowKey: (row: Row) => string;
  sort?: TableSort;
  onSort?: (sort: TableSort) => void;
  /** A table, or two-line cards; by default a table on a computer and cards on a phone. */
  layout?: 'table' | 'cards';
}

const TH = 'border-rule border-b px-3 py-2.5 text-left font-medium text-meta text-muted';

/**
 * The shared table (style guide, "Elements decided but not built"): headers that sort, with an
 * arrow on the sorted column and `aria-sort`; numbers right-aligned in `mono`. On a phone the rows
 * become two-line cards: the first column, then the others on one caption line in the body font.
 * A sort menu for the phone belongs above it, on the page.
 */
export function Table<Row>({
  label,
  columns,
  rows,
  rowKey,
  sort,
  onSort,
  layout,
}: TableProps<Row>) {
  const device = useDevice();
  const shape = layout ?? (device === 'phone' ? 'cards' : 'table');
  const [first, ...rest] = columns;
  if (first === undefined) return null;

  if (shape === 'cards') {
    const second = rest.filter((column) => column.hideOnPhone !== true);
    return (
      <ul aria-label={label} className="m-0 flex list-none flex-col p-0">
        {rows.map((row) => (
          <li
            key={rowKey(row)}
            className="flex flex-col gap-1 border-rule border-b py-2 last:border-b-0"
          >
            <div className="min-w-0">{first.cell(row)}</div>
            {second.length > 0 && (
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-meta text-muted">
                {second.map((column, index) => (
                  <span key={column.id} className="inline-flex items-center gap-1.5">
                    {index > 0 && <span aria-hidden="true">·</span>}
                    <span className="sr-only">{`${column.header} `}</span>
                    {(column.phoneCell ?? column.cell)(row)}
                  </span>
                ))}
              </div>
            )}
          </li>
        ))}
      </ul>
    );
  }

  return (
    <table aria-label={label} className="w-full border-collapse">
      <thead>
        <tr>
          {columns.map((column) => {
            const sorted = sort?.column === column.id ? sort.direction : null;
            const align = column.numeric === true ? 'text-right' : 'text-left';
            return (
              <th
                key={column.id}
                aria-sort={
                  column.sortable !== true
                    ? undefined
                    : sorted === null
                      ? 'none'
                      : sorted === 'asc'
                        ? 'ascending'
                        : 'descending'
                }
                className={`${TH} ${align} ${column.className ?? ''}`}
              >
                {column.sortable === true && onSort !== undefined ? (
                  <AriaButton
                    onPress={() =>
                      onSort({
                        column: column.id,
                        direction:
                          sorted === null
                            ? (column.firstDirection ?? 'asc')
                            : sorted === 'asc'
                              ? 'desc'
                              : 'asc',
                      })
                    }
                    className={`inline-flex cursor-pointer items-center gap-1.5 rounded-control font-medium outline-brass-hi hover:text-text data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2 ${sorted === null ? '' : 'text-text'}`}
                  >
                    {column.header}
                    {sorted === 'asc' && (
                      <ArrowUp size={14} aria-hidden="true" className="text-brass-hi" />
                    )}
                    {sorted === 'desc' && (
                      <ArrowDown size={14} aria-hidden="true" className="text-brass-hi" />
                    )}
                  </AriaButton>
                ) : (
                  column.header
                )}
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr
            key={rowKey(row)}
            className="[&:not(:last-child)>td]:border-rule [&:not(:last-child)>td]:border-b"
          >
            {columns.map((column) => (
              <td
                key={column.id}
                className={`px-3 py-2 ${column.numeric === true ? 'mono text-right' : ''} ${column.className ?? ''}`}
              >
                {column.cell(row)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Page numbers under a table or a grid: "49–96 of 120" with the previous and next page. */
export function Pager({
  page,
  pageSize,
  total,
  onPage,
}: {
  /** From 0. */
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
}) {
  const { t } = useLingui();
  const from = total === 0 ? 0 : page * pageSize + 1;
  const to = Math.min(total, (page + 1) * pageSize);
  const range = `${from}–${to}`;
  return (
    <nav aria-label={t`Pages`} className="flex items-center justify-end gap-2">
      <span className="mono text-muted">{t`${range} of ${total}`}</span>
      <Button
        size="icon"
        variant="quiet"
        aria-label={t`Previous page`}
        isDisabled={page === 0}
        onPress={() => onPage(page - 1)}
      >
        <ChevronLeft size={16} aria-hidden="true" />
      </Button>
      <Button
        size="icon"
        variant="quiet"
        aria-label={t`Next page`}
        isDisabled={to >= total}
        onPress={() => onPage(page + 1)}
      >
        <ChevronRight size={16} aria-hidden="true" />
      </Button>
    </nav>
  );
}
