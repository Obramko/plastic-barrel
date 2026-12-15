import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Folder,
  Grid,
  List,
  Repeat,
  Search,
  WarningAlt,
} from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useId, useState } from 'react';
import { Input, Label, SearchField } from 'react-aria-components';
import { type PrinterView, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { Section } from '../../ui/Section.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { Select } from '../../ui/Select.tsx';
import { useDuration } from '../files/describe.tsx';
import { PrinterFileBrowser } from '../files/PrinterFileBrowser.tsx';
import { printerFolderQuery } from '../files/queries.ts';
import { ThumbnailZoom, ZoomButton } from '../files/ThumbnailZoom.tsx';
import { PrinterSays } from '../printer/PrinterSays.tsx';
import { CannotPrintHere, cannotPrintHere } from './CannotPrintHere.tsx';
import { PlatePicture } from './PlatePicture.tsx';
import { PrintTimeSource } from './PrintTimeSource.tsx';
import {
  applyFilters,
  choicePrintS,
  type Filters,
  groupPlates,
  type PlateGroup,
  type PlateHit,
  type PlateSort,
  type PlateTab,
  searchPlates,
  sortChoices,
} from './plateGroups.ts';
import { type PlateChoice, printerPlatesQuery, printerRunsQuery } from './queries.ts';
import { SwitchToManual } from './RepairWayOut.tsx';
import { useRefusalText } from './refusals.ts';
import { lastPrinted, runFileTitle, runOneOff, runPlate } from './runPlate.ts';
import { useRunResult, useRunTime } from './runText.ts';
import type { OneOffTarget, PlateTarget } from './StartDialog.tsx';
import { useHeatingText } from './StrayHeat.tsx';
import { useStrayHeat } from './useOpenRuns.ts';

const VIEW_KEY = 'pb.platePickerView';
/** The runs read for the last print: the History tab's, so both share one read. */
const LAST_RUNS = 10;

function storedView(): 'list' | 'cards' {
  try {
    return localStorage.getItem(VIEW_KEY) === 'cards' ? 'cards' : 'list';
  } catch {
    return 'list';
  }
}

/** What "Last print here" starts again: a plate version, or a one-off file the farm keeps. */
export type RepeatTarget =
  | { kind: 'plate'; choice: PlateTarget }
  | { kind: 'upload'; upload: OneOffTarget };

export interface PlatePickerProps {
  printer: PrinterView;
  onPick: (choice: PlateChoice) => void;
  onPickPlate: (plateId: string) => void;
  onPrintOnce: (file: { path: string; sizeBytes: number; modifiedAt: string }) => void;
  onLinked: (versionId: string) => void;
  /** Prints the plate or the one-off file this printer printed last again, through the start dialog. */
  onRepeat: (target: RepeatTarget) => void;
  onClose: () => void;
  /** Shown as a section of the printer's Print tab instead of a dialog; it has no Cancel then. */
  inline?: boolean;
  /** Buttons at the end of each plate row of the list, such as putting it into a queue. */
  rowActions?: (choice: PlateChoice) => ReactNode;
}

/** A dialog, or a section of a page when `inline`. */
function PickerShell({
  inline,
  title,
  onClose,
  children,
}: {
  inline: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  if (inline) return <Section title={title}>{children}</Section>;
  return (
    <Modal title={title} isOpen onOpenChange={(open) => !open && onClose()} wide>
      {children}
    </Modal>
  );
}

/** "16:00" today, "tomorrow 16:00", then "30 Oct, 16:00". */
function useVisitTime(): (at: string) => string {
  const { t } = useLingui();
  const dates = useDates();
  const now = useNow();
  const day = (date: Date) =>
    dates.format(date, { year: 'numeric', month: 'numeric', day: 'numeric' });
  const nextDay = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  return (at) => {
    const when = new Date(at);
    const time = dates.time(when);
    if (day(when) === day(now)) return time;
    if (day(when) === day(nextDay)) return t`tomorrow ${time}`;
    const date = dates.format(when, { day: 'numeric', month: 'short' });
    return t`${date}, ${time}`;
  };
}

/** The planned visit that clears a print started now, and the wait before it. */
function VisitFit({ fit, inline }: { fit: PlateChoice['fit']; inline?: boolean }) {
  const { t } = useLingui();
  const duration = useDuration();
  const visitTime = useVisitTime();
  if (fit === null) return null;
  const at = visitTime(fit.visitAt);
  const wait = duration(fit.waitS);
  const missed = fit.missedAt === null ? null : visitTime(fit.missedAt);
  const by = fit.missedByS === null ? '' : duration(fit.missedByS);
  return (
    <span
      className={`flex shrink-0 text-sm ${inline ? 'flex-wrap gap-x-1.5' : 'flex-col desk:items-end desk:text-right'} ${fit.close ? 'text-done' : 'text-muted'}`}
    >
      <span className="font-medium">{t`visit ${at}`}</span>
      {missed === null ? (
        <span>{t`waits ${wait}`}</span>
      ) : (
        <span className="text-check">{t`misses the ${missed} visit by ${by}`}</span>
      )}
    </span>
  );
}

/**
 * A plate's print time as the print dialog writes it, with the mark of where it comes from: the
 * version's finished prints, else the slicer; null with neither. `interactive` false inside a button.
 */
export function usePlateTime(): (
  choice: Partial<Pick<PlateChoice, 'durationS' | 'historyS'>>,
  interactive?: boolean,
) => ReactNode {
  const duration = useDuration();
  return (choice, interactive = true) => {
    const seconds = choicePrintS(choice);
    if (seconds === null) return null;
    return (
      <span className="inline-flex items-center gap-1 whitespace-nowrap">
        {duration(seconds)}
        <PrintTimeSource
          fromHistory={choice.historyS != null}
          slicerS={choice.durationS ?? null}
          interactive={interactive}
        />
      </span>
    );
  };
}

/** Time, grams, version and what the printer holds, in one line. */
function useFacts(printerName: string): (choice: PlateChoice) => ReactNode {
  const plateTime = usePlateTime();
  return (choice) => {
    const { versionNumber, heldVersion } = choice;
    const grams = Math.round(choice.grams);
    // The facts sit in the plate's button, so the mark cannot be a button of its own.
    const time = plateTime(choice, false);
    const facts =
      time === null ? (
        <Trans>
          version {versionNumber}, {grams} g
        </Trans>
      ) : (
        <Trans>
          {time}, {grams} g, version {versionNumber}
        </Trans>
      );
    if (choice.onPrinter) {
      return (
        <Trans>
          {facts}, on {printerName}
        </Trans>
      );
    }
    return heldVersion === null ? (
      facts
    ) : (
      <Trans>
        {facts}, {printerName} has version {heldVersion}
      </Trans>
    );
  };
}

const yields = (choice: PlateChoice) =>
  choice.parts.map(({ name, count }) => `${name} ×${count}`).join(', ');

function PlateZoom({ choice, onZoom }: { choice: PlateChoice; onZoom: () => void }) {
  const { t } = useLingui();
  const name = choice.plateName;
  if (choice.thumbnailUrl === null) return null;
  return <ZoomButton label={t`Enlarge the picture of ${name}`} onPress={onZoom} />;
}

function PlateRow({
  choice,
  why,
  facts,
  onPick,
  onZoom,
  actions,
}: {
  choice: PlateChoice;
  why?: string | undefined;
  facts: (choice: PlateChoice) => ReactNode;
  onPick: () => void;
  onZoom: () => void;
  /** Buttons at the end of the row, such as putting the plate into a queue. */
  actions?: ReactNode;
}) {
  const given = yields(choice);
  return (
    <li
      className={`relative [&>button:first-child]:top-11 [&>button:first-child]:left-11 ${actions === undefined ? '' : 'flex flex-col gap-2 desk:flex-row desk:items-center'}`}
    >
      <PlateZoom choice={choice} onZoom={onZoom} />
      <Button
        variant="plain"
        onPress={onPick}
        className="flex min-h-20 w-full min-w-0 items-center gap-x-3 gap-y-1 whitespace-normal text-left desk:flex-1"
      >
        <PlatePicture url={choice.thumbnailUrl} className="size-16" />
        <span className="flex min-w-0 flex-1 flex-col whitespace-normal">
          <span className="break-words font-medium text-text">{choice.plateName}</span>
          {given !== '' && <span className="text-sm text-text">{given}</span>}
          <span className="text-muted text-sm">{facts(choice)}</span>
          {why !== undefined && <span className="text-muted text-sm">{why}</span>}
          <span className="desk:hidden">
            <VisitFit fit={choice.fit} inline />
          </span>
        </span>
        <span className="hidden desk:block">
          <VisitFit fit={choice.fit} />
        </span>
      </Button>
      {actions}
    </li>
  );
}

function PlateCard({
  choice,
  facts,
  onPick,
  onZoom,
}: {
  choice: PlateChoice;
  facts: (choice: PlateChoice) => ReactNode;
  onPick: () => void;
  onZoom: () => void;
}) {
  return (
    <li className="relative [&>button:first-child]:top-3 [&>button:first-child]:right-3">
      <PlateZoom choice={choice} onZoom={onZoom} />
      <Button
        variant="plain"
        onPress={onPick}
        className="flex h-full w-full flex-col items-stretch gap-1.5 whitespace-normal p-2.5 text-left"
      >
        <PlatePicture url={choice.thumbnailUrl} className="aspect-square w-full" />
        <span className="line-clamp-2 whitespace-normal break-words font-medium text-text">
          {choice.plateName}
        </span>
        <span className="whitespace-normal text-muted text-sm">{facts(choice)}</span>
        <span className="mt-auto">
          <VisitFit fit={choice.fit} inline />
        </span>
      </Button>
    </li>
  );
}

/**
 * The plate this printer printed last, offered again above the search: one press opens the start
 * dialog with that version, so a repeat is always looked at before it starts.
 */
function LastPrint({
  printerId,
  onRepeat,
}: {
  printerId: string;
  onRepeat: (target: RepeatTarget) => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const result = useRunResult();
  const runTime = useRunTime();
  const headingId = useId();
  const runs = useQuery(printerRunsQuery(api, printerId, LAST_RUNS)).data ?? [];
  const run = lastPrinted(runs);
  const plate = run === undefined ? null : runPlate(run);
  const oneOff = run === undefined ? null : runOneOff(run);
  const target: RepeatTarget | null =
    plate !== null
      ? { kind: 'plate', choice: plate }
      : oneOff !== null
        ? { kind: 'upload', upload: oneOff }
        : null;
  if (run === undefined || target === null) return null;
  const what = (() => {
    if (plate === null) {
      const title = runFileTitle(run);
      return t`${title}, no plate`;
    }
    const { plateName, versionNumber } = plate;
    return t`${plateName}, version ${versionNumber}`;
  })();
  const thumbnailUrl =
    plate !== null ? (plate.thumbnailUrl ?? null) : (oneOff?.thumbnailUrl ?? null);
  return (
    <section
      aria-labelledby={headingId}
      className="flex items-center gap-3 border-rule border-b pb-3"
    >
      <PlatePicture url={thumbnailUrl} className="size-14" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <h3 id={headingId} className="m-0 font-medium text-meta text-muted">
          <Trans>Last print here</Trans>
        </h3>
        <span className="[overflow-wrap:anywhere] font-medium">{what}</span>
        <span className="text-muted">
          {runTime(run)} · {result(run)}
        </span>
      </span>
      <Button className="shrink-0" onPress={() => onRepeat(target)}>
        <Repeat size={16} aria-hidden="true" />
        <Trans>Repeat</Trans>
      </Button>
    </section>
  );
}

/** "Print" on a printer's page: one list of plates, grouped, filtered and sorted (F89). */
export function PlatePicker({
  printer,
  onPick,
  onPickPlate,
  onPrintOnce,
  onLinked,
  onRepeat,
  onClose,
  inline = false,
  rowActions,
}: PlatePickerProps) {
  const { t } = useLingui();
  const api = useApi();
  const printerName = printer.name;
  const refusalText = useRefusalText(printerName);
  const heatingText = useHeatingText(printer);
  const stray = useStrayHeat()(printer);
  const me = useMe().data;
  const canOperate = me != null && can(me, 'printers.operate');
  const visitTime = useVisitTime();
  const dates = useDates();
  const facts = useFacts(printerName);
  const plates = useQuery(printerPlatesQuery(api, printer.id));
  const [search, setSearch] = useState('');
  const [filesOpen, setFilesOpen] = useState(false);
  const [chosenTab, setTab] = useState<PlateTab | null>(null);
  const [view, setView] = useState(storedView);
  const [filters, setFilters] = useState<Filters>({ customerId: '', productId: '', spool: false });
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [chosenSort, setSort] = useState<PlateSort | null>(null);
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const [zoomed, setZoomed] = useState<PlateChoice | null>(null);
  const searching = search.trim() !== '';
  const rootFiles = useQuery({ ...printerFolderQuery(api, printer.id, ''), enabled: searching });

  const data = plates.data;
  const printable = data?.printable ?? [];
  const needs = data?.needs ?? [];
  const visits = data?.visits ?? [];
  const refusals = data?.refusals ?? [];
  const tab = chosenTab ?? (needs.length > 0 ? 'need' : 'products');
  const sort = chosenSort ?? (visits.length > 0 ? 'visit' : 'longest');
  const filterCount =
    (filters.customerId === '' ? 0 : 1) +
    (filters.productId === '' ? 0 : 1) +
    (filters.spool ? 1 : 0);
  const filtered = applyFilters(printable, filters);
  const groups = groupPlates(tab, filtered, needs, filters).map((group) => ({
    ...group,
    choices: sortChoices(group.choices, sort, group.need),
  }));
  /** Whether an order has plates on this printer, whatever the filters hide. */
  const hasPlates = (need: PlateGroup['need']) =>
    printable.some((choice) =>
      choice.parts.some((part) => need?.parts.some((entry) => entry.partId === part.partId)),
    );
  const shownCount = new Set(groups.flatMap((group) => group.choices.map((c) => c.plateId))).size;

  const pick = (choice: PlateChoice) => onPick(choice);
  const setView_ = (next: 'list' | 'cards') => {
    setView(next);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      // A browser without storage keeps the view for this dialog.
    }
  };
  const reset = () => setFilters({ customerId: '', productId: '', spool: false });

  const list = (choices: PlateChoice[]) =>
    view === 'cards' ? (
      <ul className="m-0 grid list-none grid-cols-2 gap-2.5 p-0 desk:grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))]">
        {choices.map((choice) => (
          <PlateCard
            key={choice.plateId}
            choice={choice}
            facts={facts}
            onPick={() => pick(choice)}
            onZoom={() => setZoomed(choice)}
          />
        ))}
      </ul>
    ) : (
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {choices.map((choice) => (
          <PlateRow
            key={choice.plateId}
            choice={choice}
            facts={facts}
            onPick={() => pick(choice)}
            onZoom={() => setZoomed(choice)}
            {...(rowActions === undefined ? {} : { actions: rowActions(choice) })}
          />
        ))}
      </ul>
    );

  const groupTitle = (group: PlateGroup) => {
    if (group.need !== null) return group.need.orderName;
    if (group.service) return t({ message: 'Service', context: 'a group of service plates' });
    return group.title ?? (tab === 'products' ? t`No product` : t`No parts`);
  };
  const lacking = (group: PlateGroup) => {
    const missing = group.need?.parts
      .map(({ name, remaining }) => `${name} ${remaining}`)
      .join(', ');
    return missing === undefined ? null : t`short of ${missing}`;
  };
  const isOpen = (group: PlateGroup, index: number) =>
    toggled[group.key] ?? (tab === 'need' || index === 0);

  const groupList = groups.map((group, index) => {
    const open = isOpen(group, index);
    const count = group.choices.length;
    const deadline = group.need?.deadline ?? null;
    const by =
      deadline === null
        ? null
        : (() => {
            const day = dates.format(new Date(deadline), { day: 'numeric', month: 'short' });
            return t`by ${day}`;
          })();
    return (
      <section
        key={group.key}
        className="flex flex-col gap-1 border-rule border-b pb-2 last:border-b-0"
      >
        <h3 className="m-0 text-base">
          <Button
            variant="quiet"
            aria-expanded={open}
            onPress={() => setToggled((was) => ({ ...was, [group.key]: !open }))}
            className="flex min-h-11 w-full items-center gap-2 whitespace-normal px-0 text-left"
          >
            {open ? (
              <ChevronDown size={16} aria-hidden="true" />
            ) : (
              <ChevronRight size={16} aria-hidden="true" />
            )}
            <span className="flex min-w-0 grow flex-col whitespace-normal">
              <span className="break-words font-semibold text-text">{groupTitle(group)}</span>
              {lacking(group) !== null && (
                <span className="text-meta text-muted">{lacking(group)}</span>
              )}
            </span>
            <span className="shrink-0 text-meta text-muted">
              {by ?? t({ message: plural(count, { one: '# plate', other: '# plates' }) })}
            </span>
          </Button>
        </h3>
        {open && group.need?.spoolRefused === true && (
          <p className="m-0 flex items-start gap-2 pl-6 text-check">
            <WarningAlt size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
            {t`The order does not take the spool on ${printerName}.`}
          </p>
        )}
        {open && count === 0 && group.need !== null && (
          <p className="m-0 pl-6 text-muted">
            {hasPlates(group.need)
              ? t`The filters hide the plates of this order.`
              : t`No plate of this order prints on ${printerName}.`}
          </p>
        )}
        {open && count > 0 && <div className="pl-6">{list(group.choices)}</div>}
      </section>
    );
  });

  const hits: PlateHit[] = searching ? searchPlates(filtered, search) : [];
  const needle = search.trim().toLocaleLowerCase();
  const files = searching
    ? (rootFiles.data?.files ?? []).filter((file) => file.name.toLocaleLowerCase().includes(needle))
    : [];
  const elsewhere = searching
    ? (data?.elsewhere ?? []).filter((plate) =>
        plate.plateName.toLocaleLowerCase().includes(needle),
      )
    : [];
  const notHere = cannotPrintHere(data?.refused ?? [], printable, refusals);
  const notHereFound = searching
    ? notHere.filter((plate) => plate.plateName.toLocaleLowerCase().includes(needle))
    : notHere;
  const whyText = (hit: PlateHit) => {
    if (hit.why === null) return undefined;
    const { kind, text } = hit.why;
    if (kind === 'part') return t`part: ${text}`;
    return kind === 'product' ? t`product: ${text}` : t`file: ${text}`;
  };

  const results = (
    <>
      {hits.length + files.length > 0 && (
        <p className="m-0 text-muted">
          {t({ message: plural(hits.length, { one: '# plate', other: '# plates' }) })}
          {files.length > 0 &&
            `, ${t({ message: plural(files.length, { one: '# file', other: '# files' }) })}`}
        </p>
      )}
      {hits.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {hits.map((hit) => (
            <PlateRow
              key={hit.choice.plateId}
              choice={hit.choice}
              why={whyText(hit)}
              facts={facts}
              onPick={() => pick(hit.choice)}
              onZoom={() => setZoomed(hit.choice)}
            />
          ))}
        </ul>
      )}
      {files.length > 0 && (
        <section className="flex flex-col gap-1">
          <h3 className="m-0 font-semibold text-base">{t`Files on ${printerName}`}</h3>
          <ul className="m-0 flex list-none flex-col p-0">
            {files.map((file) => (
              <li key={file.path} className="border-rule border-t py-1">
                <Button
                  variant="quiet"
                  onPress={() => setFilesOpen(true)}
                  className="mono w-full justify-start text-left"
                >
                  {/* A button keeps its text on one line: a file name has no spaces to break at. */}
                  <span className="min-w-0 whitespace-normal wrap-anywhere">{file.name}</span>
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {hits.length === 0 && files.length === 0 && (
        <div className="flex flex-col items-start gap-2 py-4">
          <p className="m-0 font-semibold">{t`Nothing for “${search}” on ${printerName}`}</p>
          {elsewhere[0] !== undefined &&
            (() => {
              const { profileName } = elsewhere[0];
              const count = elsewhere.length;
              return (
                <p className="m-0 text-muted">
                  {t({
                    message: plural(count, {
                      one: `${profileName} has # plate with this name. A file prints only on printers of its profile.`,
                      other: `${profileName} has # plates with this name. A file prints only on printers of its profile.`,
                    }),
                  })}
                </p>
              );
            })()}
          <Button variant="plain" onPress={() => setSearch('')}>
            {t`Clear the search`}
          </Button>
        </div>
      )}
      <CannotPrintHere printerName={printerName} plates={notHereFound} defaultExpanded />
    </>
  );

  const nothingYet = data !== undefined && printable.length === 0 && needs.length === 0;
  const filteredOut = filterCount > 0 && shownCount === 0;

  const body = nothingYet ? (
    <div className="flex flex-col items-start gap-2 py-4">
      <p className="m-0 font-semibold">{t`No plate can print on ${printerName} now.`}</p>
      <p className="m-0 text-muted">
        {t`Slice a file for this profile and link it, or print a file that is on ${printerName} already.`}
      </p>
      <Link to="/plates" className="underline">
        {t`Go to plates`}
      </Link>
      <CannotPrintHere printerName={printerName} plates={notHere} defaultExpanded />
    </div>
  ) : searching ? (
    results
  ) : filteredOut ? (
    <div className="flex flex-col items-start gap-2 py-4">
      <p className="m-0 font-semibold">{t`No plate fits these filters`}</p>
      <Button variant="plain" onPress={reset}>
        {t`Reset the filters`}
      </Button>
    </div>
  ) : tab === 'need' && needs.length === 0 ? (
    <div className="flex flex-col items-start gap-2 py-4">
      <p className="m-0 font-semibold">{t`No order needs anything now`}</p>
      <p className="m-0 text-muted">{t`Every active order has the parts it needs.`}</p>
      <Button variant="plain" onPress={() => setTab('products')}>
        {t`Show products`}
      </Button>
    </div>
  ) : (
    <>
      {filterCount > 0 && (
        <p className="m-0 text-muted">{t`${shownCount} of ${printable.length} plates`}</p>
      )}
      {tab === 'all' ? list(groups[0]?.choices ?? []) : groupList}
      {tab === 'products' && (data?.withoutPlates.length ?? 0) > 0 && (
        <p className="m-0 text-meta text-muted">
          {(() => {
            const names = data?.withoutPlates.map(({ name }) => name).join(', ') ?? '';
            return t`No plates for ${printerName}: ${names}.`;
          })()}
        </p>
      )}
      <CannotPrintHere printerName={printerName} plates={notHere} />
    </>
  );

  const customerOptions = [
    { id: '', label: t`all` },
    ...(data?.customers ?? []).map(({ id, name }) => ({ id, label: name })),
  ];
  const productOptions = [
    { id: '', label: t`all` },
    ...[...new Map(printable.flatMap((c) => c.products).map((p) => [p.id, p])).values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(({ id, name }) => ({ id, label: name })),
  ];
  const filterFields = (
    <>
      <Select
        labelSize="small"
        label={t`Customer`}
        options={customerOptions}
        value={filters.customerId}
        onChange={(customerId) => setFilters((was) => ({ ...was, customerId }))}
      />
      <Select
        labelSize="small"
        label={t`Product`}
        options={productOptions}
        value={filters.productId}
        onChange={(productId) => setFilters((was) => ({ ...was, productId }))}
      />
      <Checkbox
        isSelected={filters.spool}
        onChange={(spool) => setFilters((was) => ({ ...was, spool }))}
      >
        {t`Fits the spool on ${printerName}`}
      </Checkbox>
      {filterCount > 0 && (
        <Button variant="quiet" onPress={reset}>
          {t`Reset the filters`}
        </Button>
      )}
    </>
  );

  return (
    <PickerShell
      inline={inline}
      title={inline ? t`Choose a plate yourself` : t`Print on ${printerName}`}
      onClose={onClose}
    >
      <div className="flex min-w-0 flex-col gap-3">
        <PrinterSays printer={printer} />
        {refusals.map((refusal) =>
          refusal === 'out_of_service' && canOperate ? (
            <div key={refusal} className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <Alert tone="warning" className="min-w-0 grow basis-64">
                {refusalText(refusal)}
              </Alert>
              <SwitchToManual printer={printer} />
            </div>
          ) : (
            <Alert key={refusal} tone="warning">
              {refusal === 'heating' ? heatingText(stray) : refusalText(refusal)}
            </Alert>
          ),
        )}
        {filesOpen ? (
          <>
            <div>
              <Button variant="quiet" onPress={() => setFilesOpen(false)} className="px-0">
                <ArrowLeft size={16} aria-hidden="true" />
                {t`Back to plates`}
              </Button>
            </div>
            <PrinterFileBrowser
              printerId={printer.id}
              printerName={printerName}
              mode="pick"
              onChoosePlate={onPickPlate}
              onLinked={onLinked}
              onPrintOnce={onPrintOnce}
            />
          </>
        ) : (
          <>
            <LastPrint printerId={printer.id} onRepeat={onRepeat} />
            <div
              className={`flex flex-col gap-2 border-rule border-b pb-3 ${inline ? '' : '-mx-4 desk:-mx-6 sticky top-0 z-10 bg-surface px-4 desk:px-6'}`}
            >
              <SearchField
                aria-label={t`Plate, part, product or file`}
                value={search}
                onChange={setSearch}
                className="relative"
              >
                <Label className="sr-only">
                  <Trans>Plate, part, product or file</Trans>
                </Label>
                <Input
                  placeholder={t`Plate, part, product or file`}
                  className="min-h-11 w-full rounded-control border border-rule bg-field px-3 pl-9 text-text"
                />
                <Search
                  size={16}
                  aria-hidden="true"
                  className="-translate-y-1/2 absolute top-1/2 left-3 text-muted"
                />
              </SearchField>
              {!nothingYet && (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    {!searching && (
                      <SegmentedControl<PlateTab>
                        label={t`Group plates by`}
                        labelHidden
                        value={tab}
                        onChange={setTab}
                        options={[
                          {
                            id: 'need',
                            label: needs.length > 0 ? t`Needed now ${needs.length}` : t`Needed now`,
                          },
                          { id: 'products', label: t`Products` },
                          { id: 'parts', label: t`Parts` },
                          { id: 'all', label: t`All` },
                        ]}
                      />
                    )}
                    <div className="flex w-full min-w-0 items-center justify-end gap-2 desk:w-auto desk:flex-1">
                      <Button
                        variant="plain"
                        aria-expanded={filtersOpen}
                        onPress={() => setFiltersOpen((was) => !was)}
                        className="desk:hidden"
                      >
                        {filterCount > 0 ? t`Filters ${filterCount}` : t`Filters`}
                      </Button>
                      <Select
                        className="min-w-0 flex-1 desk:flex-none"
                        label={t`Sort`}
                        labelHidden
                        options={[
                          ...(visits.length > 0
                            ? [{ id: 'visit', label: t`closest to a visit` }]
                            : []),
                          { id: 'longest', label: t`longest` },
                          { id: 'quickest', label: t`quickest` },
                          ...(tab === 'need' ? [{ id: 'covers', label: t`covers the most` }] : []),
                          { id: 'name', label: t`by name` },
                        ]}
                        value={sort}
                        onChange={(next) => setSort(next as PlateSort)}
                      />
                      {!searching && (
                        <div className="flex shrink-0 rounded-control border border-rule">
                          <Button
                            variant={view === 'list' ? 'plain' : 'quiet'}
                            size="icon"
                            aria-label={t`List`}
                            aria-pressed={view === 'list'}
                            onPress={() => setView_('list')}
                          >
                            <List size={16} aria-hidden="true" />
                          </Button>
                          <Button
                            variant={view === 'cards' ? 'plain' : 'quiet'}
                            size="icon"
                            aria-label={t`Cards`}
                            aria-pressed={view === 'cards'}
                            onPress={() => setView_('cards')}
                          >
                            <Grid size={16} aria-hidden="true" />
                          </Button>
                        </div>
                      )}
                    </div>
                  </div>
                  <div
                    className={`${filtersOpen ? 'flex flex-col items-stretch' : 'hidden'} gap-x-3 gap-y-1 desk:flex desk:flex-row desk:flex-wrap desk:items-center`}
                  >
                    {filterFields}
                  </div>
                </>
              )}
            </div>
            {plates.isError && (
              <Alert tone="error">
                <Trans>Could not read the plates.</Trans>
              </Alert>
            )}
            {visits.length > 0 && !searching && (
              <p className="m-0 text-sm">
                <span className="text-muted">{t`Next visits:`}</span>{' '}
                {visits
                  .slice(0, 4)
                  .map(({ at, printers }) => `${visitTime(at)} (${printers})`)
                  .join(', ')}
              </p>
            )}
            {body}
          </>
        )}
        <div
          className={`flex items-center gap-2 ${inline ? '' : '-mx-4 desk:-mx-6 sticky bottom-0 z-10 border-rule border-t bg-surface px-4 pt-3 desk:px-6'}`}
        >
          {!filesOpen && (
            <Button
              variant="plain"
              onPress={() => setFilesOpen(true)}
              className="min-w-0 text-left"
            >
              <Folder size={16} aria-hidden="true" className="shrink-0" />
              {/* A long printer name wraps instead of widening the page on a phone. */}
              <span className="min-w-0 whitespace-normal wrap-anywhere">
                <Trans>Files on {printerName}</Trans>
              </span>
            </Button>
          )}
          <span className="grow" />
          {!inline && (
            <Button variant="quiet" onPress={onClose}>
              <Trans>Cancel</Trans>
            </Button>
          )}
        </div>
      </div>
      {zoomed !== null && zoomed.thumbnailUrl !== null && (
        <ThumbnailZoom
          name={zoomed.plateName}
          url={zoomed.thumbnailUrl}
          onClose={() => setZoomed(null)}
        />
      )}
    </PickerShell>
  );
}
