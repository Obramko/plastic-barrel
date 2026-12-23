import { ArrowDown, ArrowRight, ArrowUp, Close, Reset, SettingsAdjust } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import {
  type ConditionColumn,
  type ConditionSort,
  DEFAULT_SETTINGS,
  type SortDirection,
} from '@plastic-barrel/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Fragment, useEffect, useRef, useState } from 'react';
import {
  Button as AriaButton,
  Dialog,
  DialogTrigger,
  Header,
  Popover,
} from 'react-aria-components';
import { type PrinterView, type SettingsBody, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { useDevice } from '../../app/device.ts';
import { imageUrl, profilesQuery } from '../../app/models.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { printersQuery } from '../../app/printers.ts';
import { SETTINGS_KEY, useSaveSettings, useSettings } from '../../app/settings.ts';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { Select } from '../../ui/Select.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { usePrinterStatus } from '../farm/status.ts';
import { BedMeshPicture } from '../printer/BedMeshPicture.tsx';
import { latestMeshesQuery } from '../printer/bedChart.ts';
import { SpoolGramsSource } from '../spools/SpoolGrams.tsx';
import { type ConditionColumnText, useConditionColumns } from './columns.tsx';
import {
  type ConditionRow,
  columnsFrom,
  columnsText,
  idleShare,
  needsAttention,
  sortRows,
  worstFirst,
} from './condition.ts';
import {
  type PrinterStats,
  printerStatsQuery,
  STATS_PERIODS,
  type StatsPeriod,
} from './queries.ts';
import { TIME_PARTS, TimeBar, TimeSwatch, useTimeWords } from './TimeBar.tsx';

const NO_STATS: Omit<PrinterStats, 'printerId'> = {
  ended: 0,
  failed: 0,
  parts: 0,
  rejected: 0,
  prints: 0,
  printedS: 0,
  filamentMm: 0,
  lastCheckedAt: null,
  configChangedAt: null,
  time: { periodS: 0, printingS: 0, waitingS: 0, unavailableS: 0, idleS: 0 },
  bed: { measureS: null, firstMm: null, lastMm: null },
};

function parseSort(sort: ConditionSort): { column: ConditionColumn; direction: SortDirection } {
  const [column, direction] = sort.split(':') as [ConditionColumn, SortDirection];
  return { column, direction };
}

/** The person's columns and sort, saved behind the page, which follows at once. */
function useConditionSettings() {
  const effective = useSettings().data?.effective;
  const save = useSaveSettings();
  const queryClient = useQueryClient();
  const columns = columnsFrom(effective?.conditionColumns ?? DEFAULT_SETTINGS.conditionColumns);
  const sort = effective?.conditionSort ?? DEFAULT_SETTINGS.conditionSort;
  function change(changes: { conditionColumns?: string; conditionSort?: ConditionSort }) {
    queryClient.setQueryData<SettingsBody>(SETTINGS_KEY, (stored) =>
      stored === undefined
        ? stored
        : {
            ...stored,
            mine: { ...stored.mine, ...changes },
            effective: { ...stored.effective, ...changes },
          },
    );
    void save.mine(changes).then((result) => {
      if (!result.ok) void queryClient.invalidateQueries({ queryKey: SETTINGS_KEY });
    });
  }
  return {
    columns,
    sort,
    setColumns: (next: ConditionColumn[]) => change({ conditionColumns: columnsText(next) }),
    setSort: (next: ConditionSort) => change({ conditionSort: next }),
  };
}

function ColumnMenu({
  all,
  shown,
  onChange,
}: {
  all: ConditionColumnText[];
  shown: ConditionColumn[];
  onChange: (columns: ConditionColumn[]) => void;
}) {
  const { t } = useLingui();
  const groups = [...new Set(all.map((column) => column.group))];
  const count = shown.length;
  return (
    <DialogTrigger>
      <Button variant="plain">
        <SettingsAdjust size={16} aria-hidden="true" className="text-muted" />
        {t`Columns (${count})`}
      </Button>
      <Popover
        placement="bottom end"
        className="popup max-h-[min(44rem,85dvh)] w-[min(42rem,calc(100vw-2rem))] overflow-y-auto p-4"
      >
        <Dialog aria-label={t`Table columns`} className="flex flex-col gap-4 outline-none">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold">
              <Trans>What to show</Trans>
            </span>
            <Button
              variant="quiet"
              onPress={() => onChange(columnsFrom(DEFAULT_SETTINGS.conditionColumns))}
            >
              <Reset size={16} aria-hidden="true" />
              <Trans>Default set</Trans>
            </Button>
          </div>
          <div className="grid gap-x-6 gap-y-4 desk:grid-cols-2">
            {groups.map((group) => (
              <section key={group} className="flex flex-col">
                <Header className="pb-1 font-medium text-meta text-muted">{group}</Header>
                {all
                  .filter((column) => column.group === group)
                  .map((column) => (
                    <Checkbox
                      key={column.id}
                      isSelected={shown.includes(column.id)}
                      isDisabled={column.id === 'state'}
                      onChange={(on) =>
                        onChange(
                          on ? [...shown, column.id] : shown.filter((one) => one !== column.id),
                        )
                      }
                    >
                      <span className="flex min-w-0 flex-col py-1">
                        <span>{column.label}</span>
                        <span className="text-meta text-muted">{column.hint}</span>
                      </span>
                    </Checkbox>
                  ))}
              </section>
            ))}
          </div>
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}

function SortHeader({
  column,
  sort,
  onSort,
}: {
  column: ConditionColumnText;
  sort: ConditionSort;
  onSort: (sort: ConditionSort) => void;
}) {
  const { t } = useLingui();
  const current = parseSort(sort);
  const sorted = current.column === column.id;
  const Arrow = current.direction === 'asc' ? ArrowDown : ArrowUp;
  const label =
    column.id === 'state' && sorted && current.direction === 'asc'
      ? t`State: worst first`
      : column.label;
  return (
    <th
      scope="col"
      {...(sorted ? { 'aria-sort': current.direction === 'asc' ? 'ascending' : 'descending' } : {})}
      className={`p-0 pr-4 font-medium text-meta ${column.numeric ? 'text-right' : 'text-left'}`}
    >
      <AriaButton
        onPress={() =>
          onSort(sorted && current.direction === 'asc' ? `${column.id}:desc` : `${column.id}:asc`)
        }
        className={`inline-flex min-h-11 cursor-pointer items-center gap-1 rounded-control border-0 bg-transparent px-1 text-meta outline-brass-hi hover:text-text data-[focus-visible]:outline-2 ${column.numeric ? '-mr-1' : '-ml-1'} ${sorted ? 'font-semibold text-text' : 'font-medium text-muted'}`}
      >
        {label}
        {sorted && <Arrow size={14} aria-hidden="true" className="text-brass-hi" />}
      </AriaButton>
    </th>
  );
}

function Photo({ printer, size }: { printer: PrinterView; size: 'size-8' | 'size-10' }) {
  if (printer.photo === null) return null;
  return (
    <img
      src={imageUrl(printer.photo.id)}
      alt=""
      loading="lazy"
      className={`${size} shrink-0 rounded-control bg-ground object-contain`}
    />
  );
}

/** The newest mesh of the printer, if it has one, for the panel. */
function PanelMesh({ printerId }: { printerId: string }) {
  const meshes = useQuery(latestMeshesQuery(useApi(), printerId));
  const mesh = meshes.data?.controlled ?? meshes.data?.quick ?? null;
  if (mesh === null) return null;
  return (
    <div className="flex flex-col gap-2">
      <span className="font-medium">
        <Trans>Bed level</Trans>
      </span>
      <BedMeshPicture mesh={mesh} />
    </div>
  );
}

/** How the printer spent the period: the bar, and each part in hours beside its mark. */
function PanelTime({ stats, days }: { stats: PrinterStats; days: number }) {
  const { t, i18n } = useLingui();
  const words = useTimeWords();
  const share = idleShare(stats);
  if (share === null) return null;
  const hours = (seconds: number) => {
    const value = i18n.number(seconds / 3600, { maximumFractionDigits: 0 });
    return t`${value} h`;
  };
  const idle = i18n.number(share * 100, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return (
    <div className="flex flex-col gap-2 border-rule border-b pb-4">
      <span className="font-medium">
        {t({ message: plural(days, { one: 'Time in # day', other: 'Time in # days' }) })}
      </span>
      <TimeBar time={stats.time} size="large" />
      <dl className="m-0 flex flex-col gap-1">
        {TIME_PARTS.map(({ part }) => (
          <div key={part} className="flex items-center gap-1.5">
            <TimeSwatch part={part} />
            <dt className="min-w-0 flex-1">{words[part]}</dt>
            <dd className="m-0 mono text-muted">{hours(stats.time[part])}</dd>
          </div>
        ))}
      </dl>
      <p className="m-0 text-meta text-muted">
        <Trans>Idle {idle} % of the period, waits for a person included.</Trans>
      </p>
    </div>
  );
}

/** One printer's condition beside the list: the mesh and every column, and the way to its page. */
function ConditionPanel({
  row,
  columns,
  now,
  days,
}: {
  row: ConditionRow;
  columns: ConditionColumnText[];
  now: Date;
  days: number;
}) {
  const look = usePrinterStatus()(row.printer, now).look;
  return (
    <div className="flex flex-col gap-4">
      <StatusMark icon={look.icon} tone={look.tone} label={look.label} truncate={false} />
      <PanelMesh printerId={row.printer.id} />
      <PanelTime stats={row.stats} days={days} />
      <dl className="m-0 flex flex-col">
        {columns
          .filter((column) => column.id !== 'state' && column.id !== 'time')
          .map((column) => (
            <div
              key={column.id}
              className="flex items-baseline justify-between gap-4 border-rule border-b py-2"
            >
              <dt className="text-muted">{column.label}</dt>
              <dd className={`m-0 min-w-0 text-right ${column.numeric ? 'mono' : ''}`}>
                {column.cell(row)}
              </dd>
            </div>
          ))}
      </dl>
      <Link
        to="/printers/$printerId"
        params={{ printerId: row.printer.id }}
        className="inline-flex min-h-11 items-center gap-1.5 self-start text-brass-hi no-underline outline-brass-hi"
      >
        <Trans>Printer page</Trans>
        <ArrowRight size={16} aria-hidden="true" />
      </Link>
    </div>
  );
}

/** Elements that use the arrow keys themselves: fields, menus, lists, radio groups and dialogs. */
const OWNS_ARROWS = [
  'input',
  'textarea',
  'select',
  '[contenteditable]:not([contenteditable="false"])',
  '[aria-haspopup]:not([aria-haspopup="false"])',
  ...[
    'combobox',
    'dialog',
    'grid',
    'listbox',
    'menu',
    'menubar',
    'radiogroup',
    'slider',
    'spinbutton',
    'tablist',
    'tree',
  ].map((role) => `[role="${role}"]`),
].join(',');

/**
 * Up and Down step through the printers while the panel is open on a computer, unless focus sits
 * where those keys already mean something.
 */
function ArrowSteps({ onStep }: { onStep: (step: -1 | 1) => void }) {
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.shiftKey) return;
      if (event.target instanceof Element && event.target.closest(OWNS_ARROWS) !== null) return;
      event.preventDefault();
      onStep(event.key === 'ArrowUp' ? -1 : 1);
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onStep]);
  return null;
}

/**
 * Every printer's condition in one table (F75): the worst first, columns a person picks and sorts,
 * and the side panel with one printer's details beside the list. On a computer the panel opens on the
 * printer the address names, or on the table's first, and Up and Down move it along the table. On a
 * phone the rows are cards and the panel rises from the bottom once a card is tapped.
 */
export function ConditionPage({ printerId }: { printerId?: string | undefined } = {}) {
  const { t } = useLingui();
  const api = useApi();
  const now = useNow();
  const device = useDevice();
  const [period, setPeriod] = useState<StatsPeriod>(30);
  const [filter, setFilter] = useState<'all' | 'attention'>('all');
  // Undefined until a person picks or closes a printer: the panel then opens on its own on a computer.
  const [chosen, setChosen] = useState<string | null | undefined>(undefined);
  const tableRef = useRef<HTMLTableElement>(null);
  // How an arrow key's step shows the new row: focus follows it when focus was in the table.
  const stepped = useRef<'focus' | 'scroll' | null>(null);
  useEffect(() => {
    const how = stepped.current;
    stepped.current = null;
    if (how === null || typeof chosen !== 'string') return;
    const button = tableRef.current?.querySelector<HTMLElement>(`[data-printer="${chosen}"]`);
    if (how === 'focus') button?.focus();
    button?.closest('tr')?.scrollIntoView?.({ block: 'nearest' });
  }, [chosen]);
  const printers = useQuery(printersQuery(api));
  const stats = useQuery(printerStatsQuery(api, period));
  const profiles = useQuery(profilesQuery(api)).data ?? [];
  const settings = useConditionSettings();
  const all = useConditionColumns(now);
  const shown = all.filter((column) => settings.columns.includes(column.id));
  const { column: sortColumn, direction } = parseSort(settings.sort);
  const sortBy = all.find((column) => column.id === sortColumn) ?? all[0];

  if (printers.data === undefined) {
    return (
      <>
        <PageHeader title={t`Printer condition`} />
        {printers.isError ? (
          <p role="alert" className="m-0 text-muted">
            <Trans>Could not load the printers.</Trans>
          </p>
        ) : (
          <p role="status" className="m-0 text-muted">
            <Trans>Loading the printers…</Trans>
          </p>
        )}
      </>
    );
  }

  const rows: ConditionRow[] = printers.data.map((printer) => ({
    printer,
    stats: stats.data?.get(printer.id) ?? { printerId: printer.id, ...NO_STATS },
    profile: profiles.find((profile) => profile.id === printer.profileId) ?? null,
  }));
  const attention = rows.filter(needsAttention);
  const listed = filter === 'all' ? rows : attention;
  const sorted =
    sortColumn === 'state' && direction === 'asc'
      ? listed.toSorted(worstFirst)
      : sortRows(listed, sortBy?.sortKey ?? (() => 0), direction);
  const selected =
    chosen !== undefined
      ? (rows.find((row) => row.printer.id === chosen) ?? null)
      : device === 'computer'
        ? (rows.find((row) => row.printer.id === printerId) ?? sorted[0] ?? null)
        : null;
  const selectedId = selected?.printer.id ?? null;
  function step(by: -1 | 1) {
    const count = sorted.length;
    if (count === 0) return;
    const at = sorted.findIndex((row) => row.printer.id === selectedId);
    const index = at === -1 ? (by === 1 ? 0 : count - 1) : (at + by + count) % count;
    const next = sorted[index];
    if (next === undefined) return;
    const inTable = document.activeElement?.closest('table') === tableRef.current;
    stepped.current = inTable ? 'focus' : 'scroll';
    setChosen(next.printer.id);
  }
  const total = rows.length;
  const waiting = attention.length;

  const controls = (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <SegmentedControl
        label={t`Which printers`}
        labelHidden
        options={[
          { id: 'all', label: t`All (${total})` },
          { id: 'attention', label: t`Need attention (${waiting})` },
        ]}
        value={filter}
        onChange={setFilter}
      />
      <div className="flex flex-wrap items-end gap-3">
        <Select
          label={t`Period`}
          labelSize="small"
          layout="inline"
          options={STATS_PERIODS.map((days) => ({
            id: String(days),
            label: t({ message: plural(days, { one: '# day', other: '# days' }) }),
          }))}
          value={String(period)}
          onChange={(value) => setPeriod(Number(value) as StatsPeriod)}
        />
        <ColumnMenu all={all} shown={settings.columns} onChange={settings.setColumns} />
      </div>
    </div>
  );

  const empty =
    sorted.length === 0 ? (
      <p className="m-0 text-muted">
        {filter === 'attention' ? (
          <Trans>No printer needs attention.</Trans>
        ) : (
          <Trans>No printers on the farm yet.</Trans>
        )}
      </p>
    ) : null;

  const statsNote = stats.isError ? (
    <p role="alert" className="m-0 text-muted">
      <Trans>Could not load the printers’ runs; their numbers show as none.</Trans>
    </p>
  ) : null;

  const table = (
    <div className="max-w-full overflow-x-auto">
      {/* Columns size to what they hold, so a person's choice of many still fits; long words wrap. */}
      <table
        ref={tableRef}
        aria-label={t`Printer condition`}
        className="w-full border-collapse text-left"
      >
        <thead>
          <tr className="border-rule border-b">
            <th scope="col" className="p-0 pr-4 text-left font-medium text-meta text-muted">
              <Trans>Printer</Trans>
            </th>
            {shown.map((column) => (
              <SortHeader
                key={column.id}
                column={column}
                sort={settings.sort}
                onSort={settings.setSort}
              />
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((row) => (
            <tr
              key={row.printer.id}
              className={`relative h-12 border-rule border-b hover:bg-surface-hover ${row.printer.id === selectedId ? 'bg-brass-tint' : ''}`}
            >
              <td className="whitespace-nowrap py-1.5 pr-4">
                <span className="flex min-w-max items-center gap-2">
                  <Photo printer={row.printer} size="size-8" />
                  <AriaButton
                    onPress={() => setChosen(row.printer.id)}
                    aria-pressed={row.printer.id === selectedId}
                    data-printer={row.printer.id}
                    className="shrink-0 cursor-pointer whitespace-nowrap border-0 bg-transparent p-0 text-left font-semibold text-text outline-brass-hi after:absolute after:inset-0 after:content-[''] data-[focus-visible]:outline-2"
                  >
                    {row.printer.name}
                  </AriaButton>
                </span>
              </td>
              {shown.map((column) => (
                <td
                  key={column.id}
                  className={`py-1.5 pr-4 ${column.numeric ? 'mono text-right' : ''} ${column.id === 'warnings' || column.id === 'check' ? 'min-w-40' : 'whitespace-nowrap'}`}
                >
                  {column.cell(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  const cards = (
    <div className="flex flex-col gap-2">
      <Select
        label={t`Sort by`}
        labelSize="small"
        layout="inline"
        options={shown.map((column) => ({
          id: column.id,
          label: column.id === 'state' ? t`Worst first` : column.label,
        }))}
        value={sortColumn}
        onChange={(id) => settings.setSort(`${id as ConditionColumn}:asc`)}
      />
      <ul aria-label={t`Printer condition`} className="m-0 flex list-none flex-col p-0">
        {sorted.map((row) => {
          const look = all[0]?.cell(row);
          const { spool } = row.printer;
          const facts = shown.flatMap((column) => {
            const text = column.short(row);
            return text === null ? [] : [{ id: column.id, text }];
          });
          return (
            <li key={row.printer.id} className="border-rule border-b">
              <AriaButton
                onPress={() => setChosen(row.printer.id)}
                className="flex w-full min-w-0 cursor-pointer items-start gap-3 border-0 bg-transparent px-0 py-3 text-left text-text outline-brass-hi data-[focus-visible]:outline-2"
              >
                <Photo printer={row.printer} size="size-10" />
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="flex min-w-0 flex-wrap items-center justify-between gap-x-3">
                    <span className="truncate font-semibold text-label">{row.printer.name}</span>
                    <span>{look}</span>
                  </span>
                  {facts.length > 0 && (
                    <span className="text-meta text-muted">
                      {facts.map(({ id, text }, i) => (
                        <Fragment key={id}>
                          {i > 0 && ' · '}
                          {text}
                          {id === 'spool' && spool !== null && (
                            <>
                              {' '}
                              <SpoolGramsSource spool={spool} printerId={row.printer.id} />
                            </>
                          )}
                        </Fragment>
                      ))}
                    </span>
                  )}
                </span>
              </AriaButton>
            </li>
          );
        })}
      </ul>
    </div>
  );

  return (
    <>
      <PageHeader
        title={t`Printer condition`}
        summary={
          <span>
            {t({ message: plural(total, { one: '# printer', other: '# printers' }) })},{' '}
            {t({
              message: plural(waiting, { one: '# needs attention', other: '# need attention' }),
            })}
          </span>
        }
      />
      {controls}
      {statsNote}
      {empty ??
        (device === 'computer' ? (
          selected === null ? (
            table
          ) : (
            <div className="flex min-w-0 items-start gap-6">
              <div className="min-w-0 flex-1">{table}</div>
              <aside
                aria-label={selected.printer.name}
                className="surface sticky top-6 flex w-[26rem] shrink-0 flex-col gap-4 p-6 shadow-surface"
              >
                <div className="flex items-start justify-between gap-4">
                  {/* Said aloud when the arrow keys move the panel to another printer. */}
                  <h2 aria-live="polite" className="m-0 font-semibold text-heading">
                    {selected.printer.name}
                  </h2>
                  <Button
                    variant="quiet"
                    size="icon"
                    aria-label={t`Close`}
                    onPress={() => setChosen(null)}
                  >
                    <Close size={20} aria-hidden="true" />
                  </Button>
                </div>
                <ConditionPanel row={selected} columns={all} now={now} days={period} />
              </aside>
            </div>
          )
        ) : (
          cards
        ))}
      {device === 'computer' && empty === null && selected !== null && <ArrowSteps onStep={step} />}
      {device !== 'computer' && selected !== null && (
        <Modal
          title={selected.printer.name}
          isOpen
          onOpenChange={(open) => {
            if (!open) setChosen(null);
          }}
        >
          <ConditionPanel row={selected} columns={all} now={now} days={period} />
        </Modal>
      )}
    </>
  );
}
