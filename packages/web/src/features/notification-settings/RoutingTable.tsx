import { ChevronDown, Notification, NotificationOff, Reset } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { CHAT_KINDS, CHAT_SHELVES, type ChatShelf, type Delivery } from '@plastic-barrel/core';
import { Link } from '@tanstack/react-router';
import { Fragment, type ReactNode } from 'react';
import {
  Disclosure,
  DisclosurePanel,
  Heading,
  Button as TriggerButton,
} from 'react-aria-components';
import { useDevice } from '../../app/device.ts';
import { Button } from '../../ui/Button.tsx';
import { SegmentedControl, type SegmentedOption } from '../../ui/SegmentedControl.tsx';
import { Select } from '../../ui/Select.tsx';
import { useKindLook } from '../notifications/kinds.tsx';

/** A cell's choice: a delivery, or for a single kind "as its shelf". */
export type Choice = Delivery | 'shelf';

/** A column of the table: a channel of the person or the farm, or one group chat. */
export interface Column {
  id: string;
  label: string;
}

/** What one cell shows and how it changes. */
export interface Cell {
  value: Choice;
  /** Where the value comes from, under the control; null says nothing. */
  source?: string | null;
  /** Gives the cell back to the level above; present only while the cell holds its own value. */
  onReset?: (() => void) | undefined;
}

interface Row {
  id: string;
  label: string;
  help?: string;
}

/** The words of the shelves and the deliveries. */
export function useRoutingWords() {
  const { t } = useLingui();
  const shelves: Record<ChatShelf, { label: string; help: string }> = {
    now: {
      label: t`Now`,
      help: t`Someone is needed now: a print stopped, filament ran out, a printer needs a check.`,
    },
    visit: {
      label: t`Visit`,
      help: t`Waits for the next visit: a print finished and its plate needs clearing.`,
    },
    dispatcher: {
      label: t`Dispatcher`,
      help: t`Starts and orders: a print did not start, an order lacks details.`,
    },
  };
  const deliveries: Record<Choice, string> = {
    ring: t`With sound`,
    silent: t`Silent`,
    off: t({ message: 'Off', context: 'delivery' }),
    shelf: t`As the shelf`,
  };
  return { shelves, deliveries };
}

function choices(withShelf: boolean, words: Record<Choice, string>): SegmentedOption<Choice>[] {
  return [
    ...(withShelf ? [{ id: 'shelf' as const, label: words.shelf }] : []),
    { id: 'ring', label: words.ring, icon: Notification },
    { id: 'silent', label: words.silent, icon: NotificationOff },
    { id: 'off', label: words.off },
  ];
}

/**
 * One cell: three buttons on a computer, so a change is one press, and a list on a phone, where a
 * row of buttons per channel does not fit (owner, 2026-12-01).
 */
function DeliveryCell({
  name,
  column,
  cell,
  withShelf,
  onChange,
}: {
  /** Names the cell for screen readers: "Visit in Telegram". */
  name: string;
  column: Column;
  cell: Cell;
  withShelf: boolean;
  onChange: (choice: Choice) => void;
}) {
  const { t } = useLingui();
  const device = useDevice();
  const { deliveries } = useRoutingWords();
  const options = choices(withShelf, deliveries);
  const source = cell.source ?? undefined;
  return (
    <div className="flex flex-col items-start gap-1">
      {device === 'computer' ? (
        <SegmentedControl
          label={name}
          labelHidden
          layout="stacked"
          options={options}
          value={cell.value}
          onChange={onChange}
          {...(source === undefined ? {} : { description: source })}
        />
      ) : (
        <Select
          label={column.label}
          labelSize="small"
          layout="stacked"
          options={options.map((option) => ({ id: option.id, label: option.label }))}
          value={cell.value}
          onChange={(next) => onChange(next as Choice)}
          {...(source === undefined ? {} : { description: source })}
        />
      )}
      {cell.onReset !== undefined && (
        <Button
          variant="quiet"
          onPress={cell.onReset}
          aria-label={t`Use the farm’s value for ${name}`}
          className="-ml-4"
        >
          <Reset size={16} aria-hidden="true" />
          {t`Use the farm’s`}
        </Button>
      )}
    </div>
  );
}

interface TableProps {
  /** The heading of the first column: "Shelf" or "Kind". */
  rowHeading: string;
  /** Rows, in parts under a heading of their own when there are several. */
  parts: { heading?: string; rows: Row[] }[];
  columns: Column[];
  withShelf: boolean;
  cell: (row: string, column: string) => Cell;
  onChange: (row: string, column: string, choice: Choice) => void;
}

/**
 * Rows by columns, each cell a delivery (release spec 5.2, variant A): a table on a computer, so
 * channels compare at a glance; on a phone a card per row with one field per channel.
 */
function Grid({ rowHeading, parts, columns, withShelf, cell, onChange }: TableProps) {
  const { t } = useLingui();
  const device = useDevice();
  const name = (row: Row, column: Column) => {
    const what = row.label;
    const where = column.label;
    return t`${what} in ${where}`;
  };
  const cellOf = (row: Row, column: Column) => (
    <DeliveryCell
      name={name(row, column)}
      column={column}
      cell={cell(row.id, column.id)}
      withShelf={withShelf}
      onChange={(choice) => onChange(row.id, column.id, choice)}
    />
  );
  const rowName = (row: Row) => (
    <>
      <span className="font-medium">{row.label}</span>
      {row.help !== undefined && <span className="text-meta text-muted">{row.help}</span>}
    </>
  );

  if (device === 'phone') {
    return (
      <div className="flex flex-col gap-3">
        {parts.map((part, index) => (
          <Fragment key={part.heading ?? index}>
            {part.heading !== undefined && (
              <h3 className="m-0 font-medium text-meta text-muted">{part.heading}</h3>
            )}
            {part.rows.map((row) => (
              <div key={row.id} className="surface flex flex-col gap-3 rounded-surface p-4">
                <div className="flex flex-col gap-0.5">{rowName(row)}</div>
                {columns.map((column) => (
                  <Fragment key={column.id}>{cellOf(row, column)}</Fragment>
                ))}
              </div>
            ))}
          </Fragment>
        ))}
      </div>
    );
  }

  return (
    // Three channels do not fit a narrow window beside the section list, so the table scrolls alone.
    <div className="relative overflow-x-auto">
      <table className="w-full border-collapse text-left">
        <thead>
          <tr>
            <th className="border-rule border-b pr-3 pb-2 font-medium text-muted">{rowHeading}</th>
            {columns.map((column) => (
              <th key={column.id} className="border-rule border-b pr-3 pb-2 font-medium text-muted">
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {parts.map((part, index) => (
            <Fragment key={part.heading ?? index}>
              {part.heading !== undefined && (
                <tr>
                  <th
                    colSpan={columns.length + 1}
                    className="pt-4 pb-1 font-medium text-meta text-muted"
                  >
                    {part.heading}
                  </th>
                </tr>
              )}
              {part.rows.map((row) => (
                <tr key={row.id} className="border-rule border-b align-top">
                  <th scope="row" className="w-1/3 py-3 pr-3 font-normal">
                    <span className="flex flex-col gap-0.5">{rowName(row)}</span>
                  </th>
                  {columns.map((column) => (
                    <td key={column.id} className="py-3 pr-3">
                      {cellOf(row, column)}
                    </td>
                  ))}
                </tr>
              ))}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The shelves as rows: Now, Visit, Dispatcher. */
export function ShelfTable(props: Omit<TableProps, 'rowHeading' | 'parts' | 'withShelf'>) {
  const { t } = useLingui();
  const { shelves } = useRoutingWords();
  const rows = CHAT_SHELVES.map((shelf) => ({ id: shelf, ...shelves[shelf] }));
  return <Grid {...props} rowHeading={t`Shelf`} parts={[{ rows }]} withShelf={false} />;
}

/**
 * "Single kinds": every kind that may leave its shelf, grouped by its shelf, each cell with "As the
 * shelf" besides the deliveries (owner, 2026-12-01: all of them, not only the changed ones).
 */
export function KindsFold({
  columns,
  cell,
  onChange,
  changed,
}: Omit<TableProps, 'rowHeading' | 'parts' | 'withShelf'> & {
  /** How many cells hold a value of their own, said on the closed fold. */
  changed: number;
}) {
  const { t } = useLingui();
  const look = useKindLook();
  const { shelves } = useRoutingWords();
  const parts = CHAT_SHELVES.map((shelf) => ({
    heading: shelves[shelf].label,
    rows: CHAT_KINDS.filter((entry) => entry.shelf === shelf).map((entry) => ({
      id: entry.kind,
      label: look(entry.kind).text,
    })),
  })).filter((part) => part.rows.length > 0);
  return (
    <Disclosure className="group flex flex-col">
      <Heading className="m-0">
        <TriggerButton
          slot="trigger"
          className="-ml-1 flex min-h-11 cursor-pointer items-center gap-2 rounded-control border-0 bg-transparent px-1 font-medium text-label text-text outline-brass-hi focus-visible:outline-2"
        >
          <ChevronDown
            size={16}
            aria-hidden="true"
            className="-rotate-90 text-muted group-data-[expanded]:rotate-0"
          />
          {t`Single kinds`}
          {changed > 0 && (
            <span className="font-normal text-meta text-muted">{t`${changed} changed`}</span>
          )}
        </TriggerButton>
      </Heading>
      <DisclosurePanel>
        <div className="flex flex-col gap-2 pt-2">
          <p className="m-0 max-w-prose text-meta text-muted">
            {t`One kind apart from its shelf, such as “Print paused: silent in Telegram”.`}
          </p>
          <Grid
            rowHeading={t`Kind`}
            parts={parts}
            columns={columns}
            withShelf
            cell={cell}
            onChange={onChange}
          />
        </div>
      </DisclosurePanel>
    </Disclosure>
  );
}

/** What the table says while no chat bot runs: nothing to choose, and where to connect one. */
export function NoChannels({ children }: { children?: ReactNode }) {
  const { t } = useLingui();
  return (
    <p className="m-0 max-w-prose text-muted">
      {children ?? t`No chat bot is connected, so only the app shows notifications.`}{' '}
      <Link
        to="/settings"
        search={{ tab: 'external-services' }}
        className="text-text underline decoration-control-edge underline-offset-4 hover:decoration-text"
      >
        {t`Connect a bot in Farm settings`}
      </Link>
    </p>
  );
}
