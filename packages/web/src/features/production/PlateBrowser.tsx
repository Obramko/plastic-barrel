import {
  ArrowLeft,
  ChevronRight,
  ListBulleted,
  Thumbnail_1,
  Thumbnail_2,
  WarningAlt,
} from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useState } from 'react';
import { useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { useDevice } from '../../app/device.ts';
import { profilesQuery } from '../../app/models.ts';
import { useMe } from '../../app/session.ts';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { Select } from '../../ui/Select.tsx';
import { Pager, Table, type TableColumn } from '../../ui/Table.tsx';
import { FolderDrawing } from '../files/FolderDrawing.tsx';
import { usePlateTime } from '../printing/PlatePicker.tsx';
import { PlatePicture } from '../printing/PlatePicture.tsx';
import { Chip, LoadState, SearchBox, ServiceMark, useHassleOptions } from './bits.tsx';
import {
  type ListedPlate,
  neededParts,
  type PlateFolder,
  type PlateSort,
  type PlateSortKey,
  plateFolders,
  type SortDirection,
  selectPlates,
} from './plateList.ts';
import {
  filamentProfilesQuery,
  ordersQuery,
  type Part,
  type Plate,
  partsQuery,
} from './queries.ts';

type View = 'list' | 'small' | 'large';

const VIEW_KEY = 'pb.plates.view';
const SORT_KEY = 'pb.plates.sort';
const PAGE_SIZE = 48;

const SORTS: readonly PlateSort[] = [
  { key: 'name', direction: 'asc' },
  { key: 'name', direction: 'desc' },
  { key: 'printed', direction: 'desc' },
  { key: 'printed', direction: 'asc' },
  { key: 'time', direction: 'asc' },
  { key: 'time', direction: 'desc' },
];

const sortId = (sort: PlateSort) => `${sort.key}-${sort.direction}`;

/** What this device chose last; storage may be off, so a failure means the default. */
function stored<T>(key: string, read: (value: string | null) => T): T {
  try {
    return read(localStorage.getItem(key));
  } catch {
    return read(null);
  }
}

function store(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // The choice then lasts until the page closes.
  }
}

const savedView = (value: string | null): View =>
  value === 'list' || value === 'large' ? value : 'small';
const savedSort = (value: string | null): PlateSort =>
  SORTS.find((sort) => sortId(sort) === value) ?? { key: 'name', direction: 'asc' };

/** "Laser mouse ×2" for each part a version yields. */
function yieldText(yields: Record<string, number>, parts: readonly Part[] | undefined): string[] {
  return Object.entries(yields).map(([partId, count]) => {
    const name = parts?.find((part) => part.id === partId)?.name ?? '…';
    return `${name} ×${count}`;
  });
}

function hasUnmapped(plate: Plate): boolean {
  return plate.versions.some((version) => version.unmapped.length > 0);
}

/** "12 Nov", with the year when it is not this one; "never" without a complete print. */
function useLastPrinted(): (at: string | null) => string {
  const { t } = useLingui();
  const dates = useDates();
  const year = dates.format(useNow(60_000), { year: 'numeric' });
  return (at) => {
    if (at == null) return t({ message: 'never', context: 'last printed' });
    const when = new Date(at);
    return dates.format(when, {
      day: 'numeric',
      month: 'short',
      ...(dates.format(when, { year: 'numeric' }) === year ? {} : { year: 'numeric' }),
    });
  };
}

/**
 * The marks a plate's name carries: a service plate, which gives no parts, its hassle level and a
 * colour no slot prints.
 */
function PlateMarks({ plate, compact = false }: { plate: Plate; compact?: boolean }) {
  const hassle = useHassleOptions().find((option) => option.id === plate.hassle);
  const { t } = useLingui();
  const unmapped = hasUnmapped(plate);
  if (!plate.service && plate.hassle === 'normal' && !unmapped) return null;
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {plate.service && <ServiceMark />}
      {plate.hassle !== 'normal' && hassle !== undefined && <Chip>{hassle.label}</Chip>}
      {unmapped &&
        (compact ? (
          <span
            className="inline-flex items-center gap-1 text-check text-meta"
            title={t`does not say which slot prints a new colour`}
          >
            <WarningAlt size={14} aria-hidden="true" />
            {t`colour without a slot`}
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 text-check text-meta">
            <WarningAlt size={14} aria-hidden="true" className="shrink-0" />
            <Trans>does not say which slot prints a new colour</Trans>
          </span>
        ))}
    </span>
  );
}

interface Facts {
  parts: readonly Part[] | undefined;
  profileName: (id: string) => string | undefined;
  /** Whether plates of several printer profiles stand in one list, so each names its own. */
  showProfile: boolean;
}

/** A plate as a card: its picture, its name and, on a large card, what it yields and when it last printed. */
function PlateCard({ entry, large, facts }: { entry: ListedPlate; large: boolean; facts: Facts }) {
  const { t } = useLingui();
  const plateTime = usePlateTime();
  const lastPrinted = useLastPrinted();
  const { plate } = entry;
  const time = plateTime(
    { durationS: entry.newest?.durationS ?? null, historyS: entry.newest?.historyS ?? null },
    false,
  );
  const printed = lastPrinted(plate.lastPrintedAt);
  return (
    <li className="surface flex flex-col">
      <Link
        to="/plates/$plateId"
        params={{ plateId: plate.id }}
        className="flex h-full flex-col gap-1.5 rounded-surface p-2.5 text-text no-underline outline-brass-hi hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <PlatePicture
          url={entry.thumbnailUrl}
          lazy
          className={`${large ? 'aspect-[4/3]' : 'aspect-square'} w-full`}
        />
        <span className="break-words font-medium">{plate.name}</span>
        <PlateMarks plate={plate} compact={!large} />
        {facts.showProfile && (
          <span className="text-meta text-muted">{facts.profileName(plate.printerProfileId)}</span>
        )}
        {large && (
          <span className="text-meta text-muted">
            {yieldText(entry.newest?.yields ?? {}, facts.parts).join(', ')}
          </span>
        )}
        <span className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-muted">
          {time}
          {large && entry.materials.length > 0 && <span>{entry.materials.join(', ')}</span>}
          {large && (
            <span>
              {plate.lastPrintedAt == null ? t`never printed` : t`last printed ${printed}`}
            </span>
          )}
        </span>
      </Link>
    </li>
  );
}

/** The list: a table on a computer, two-line cards on a phone. */
function PlateTable({
  listed,
  facts,
  sort,
  onSort,
}: {
  listed: readonly ListedPlate[];
  facts: Facts;
  sort: PlateSort;
  onSort: (sort: PlateSort) => void;
}) {
  const { t } = useLingui();
  const plateTime = usePlateTime();
  const lastPrinted = useLastPrinted();
  const columns: TableColumn<ListedPlate>[] = [
    {
      id: 'name',
      header: t`Plate`,
      sortable: true,
      cell: ({ plate, thumbnailUrl }) => (
        <Link
          to="/plates/$plateId"
          params={{ plateId: plate.id }}
          className="flex min-h-11 items-center gap-3 text-text no-underline hover:text-brass-hi"
        >
          <PlatePicture url={thumbnailUrl} lazy className="size-11" />
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="break-words font-medium">{plate.name}</span>
            <PlateMarks plate={plate} />
          </span>
        </Link>
      ),
    },
    ...(facts.showProfile
      ? [
          {
            id: 'profile',
            header: t`Printer profile`,
            cell: ({ plate }: ListedPlate) => facts.profileName(plate.printerProfileId) ?? '…',
          },
        ]
      : []),
    {
      id: 'yields',
      header: t`Yields`,
      cell: ({ newest }) => (
        <span className="flex flex-wrap gap-1">
          {yieldText(newest?.yields ?? {}, facts.parts).map((text) => (
            <Chip key={text}>{text}</Chip>
          ))}
        </span>
      ),
      hideOnPhone: true,
    },
    {
      id: 'material',
      header: t`Material`,
      cell: ({ materials }) => materials.join(', '),
    },
    {
      id: 'time',
      header: t`Print time`,
      sortable: true,
      numeric: true,
      cell: ({ newest }) =>
        plateTime({ durationS: newest?.durationS ?? null, historyS: newest?.historyS ?? null }),
    },
    {
      id: 'printed',
      header: t`Last printed`,
      sortable: true,
      firstDirection: 'desc',
      numeric: true,
      phoneCell: ({ plate }) => {
        const printed = lastPrinted(plate.lastPrintedAt);
        return plate.lastPrintedAt == null ? t`never printed` : t`last printed ${printed}`;
      },
      cell: ({ plate }) =>
        plate.lastPrintedAt == null ? (
          <span className="text-faint">{lastPrinted(null)}</span>
        ) : (
          lastPrinted(plate.lastPrintedAt)
        ),
    },
    {
      id: 'versions',
      header: t`Versions`,
      numeric: true,
      cell: ({ plate }) => plate.versions.length,
      hideOnPhone: true,
    },
  ];
  return (
    <Table
      label={t`Plates`}
      columns={columns}
      rows={listed}
      rowKey={(entry) => entry.plate.id}
      sort={{ column: sort.key, direction: sort.direction }}
      onSort={(next) =>
        onSort({ key: next.column as PlateSortKey, direction: next.direction as SortDirection })
      }
    />
  );
}

/** A printer profile's folder: a row in the list, a card in the card views. */
function FolderEntry({ folder, view }: { folder: PlateFolder; view: View }) {
  const { count } = folder;
  const detail = plural(count, { one: '# plate', other: '# plates' });
  const link = { to: '/plates', search: { profile: folder.id } } as const;
  if (view === 'list') {
    return (
      <li className="border-rule border-b">
        <Link
          {...link}
          className="flex min-h-15 items-center gap-3 px-3 py-2 text-text no-underline outline-brass-hi hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          <span className="flex size-11 shrink-0 items-center justify-center text-muted">
            <FolderDrawing urls={[]} />
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="break-words font-medium">{folder.name}</span>
            <span className="text-meta text-muted">{detail}</span>
          </span>
          <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-muted" />
        </Link>
      </li>
    );
  }
  return (
    <li className="surface flex flex-col">
      <Link
        {...link}
        className="flex h-full flex-col gap-1.5 rounded-surface p-2.5 text-text no-underline outline-brass-hi hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <span className="flex aspect-[4/3] items-center justify-center rounded-control bg-field p-1 text-muted">
          <FolderDrawing urls={folder.pictures} />
        </span>
        <span className="break-words font-medium">{folder.name}</span>
        <span className="text-meta text-muted">{detail}</span>
      </Link>
    </li>
  );
}

/** "Printer profiles › Cat printer 220" on a computer; a link one level up on a phone. */
function FolderTrail({ name }: { name: string }) {
  const { t } = useLingui();
  const device = useDevice();
  if (device === 'phone') {
    return (
      <nav aria-label={t`Folder`} className="flex min-w-0 flex-col items-start gap-0.5">
        <Link
          to="/plates"
          className="inline-flex min-h-11 items-center gap-2 text-muted no-underline hover:text-text"
        >
          <ArrowLeft size={16} aria-hidden="true" />
          {t`Printer profiles`}
        </Link>
        <span aria-current="page" className="break-words font-semibold text-label">
          {name}
        </span>
      </nav>
    );
  }
  return (
    <nav aria-label={t`Folder`} className="flex min-w-0 flex-wrap items-center gap-1.5">
      <Link to="/plates" className="text-brass-hi no-underline hover:underline">
        {t`Printer profiles`}
      </Link>
      <ChevronRight size={14} aria-hidden="true" className="text-muted" />
      <span aria-current="page" className="break-words font-medium">
        {name}
      </span>
    </nav>
  );
}

function grid(view: View): string {
  return view === 'large'
    ? 'grid grid-cols-1 gap-3 min-[30rem]:grid-cols-2 desk:grid-cols-[repeat(auto-fill,minmax(15rem,1fr))]'
    : 'grid grid-cols-2 gap-3 desk:grid-cols-[repeat(auto-fill,minmax(10rem,1fr))]';
}

/**
 * The plates of the catalog like a file manager: a folder per printer profile, then the plates
 * inside as a list, small cards or large cards, with filters, an order and pages. A search at the
 * top looks in every folder.
 */
export function PlateBrowser({
  plates,
  failed,
  profileId,
}: {
  /** Undefined while loading. */
  plates: readonly Plate[] | undefined;
  failed: boolean;
  /** The open folder; null at the top. */
  profileId: string | null;
}) {
  const { t } = useLingui();
  const api = useApi();
  const canSeeOrders = useMe().data?.permissions.includes('orders.view') ?? false;
  const device = useDevice();
  const profiles = useQuery(profilesQuery(api));
  const filamentProfiles = useQuery(filamentProfilesQuery(api));
  const parts = useQuery(partsQuery(api));
  const orders = useQuery({ ...ordersQuery(api), enabled: canSeeOrders });
  const [search, setSearch] = useState('');
  const [material, setMaterial] = useState('');
  const [needed, setNeeded] = useState(false);
  const [archived, setArchived] = useState(false);
  const [view, setView] = useState<View>(() => stored(VIEW_KEY, savedView));
  const [sort, setSort] = useState<PlateSort>(() => stored(SORT_KEY, savedSort));
  const pageKey = [search, material, needed, archived, profileId, sortId(sort)].join('|');
  const [paging, setPaging] = useState({ key: pageKey, page: 0 });
  const page = paging.key === pageKey ? paging.page : 0;

  const changeSort = (next: PlateSort) => {
    setSort(next);
    store(SORT_KEY, sortId(next));
  };

  if (plates === undefined) {
    return (
      <LoadState failed={failed}>
        <Trans>Loading the plates…</Trans>
      </LoadState>
    );
  }

  const profileName = (id: string) => profiles.data?.find((profile) => profile.id === id)?.name;
  const shelf = plates.filter((plate) => plate.archived === archived);
  const profileIds = new Set(shelf.map((plate) => plate.printerProfileId));
  // With one printer profile a folder only adds a step.
  const foldersOn = profileIds.size > 1;
  const searching = search.trim() !== '';
  const showFolders = foldersOn && profileId === null && !searching;
  const context = {
    filamentProfiles: filamentProfiles.data ?? [],
    needed: neededParts(orders.data ?? []),
  };
  const query = { search, material, needed, archived, sort };
  const listed = selectPlates(
    plates,
    { ...query, profileId: foldersOn ? profileId : null },
    context,
  );
  const folders = showFolders
    ? plateFolders(
        listed,
        (profiles.data ?? []).map((profile) => ({ id: profile.id, name: profile.name })),
      )
    : [];
  const materials = [
    ...new Set(
      selectPlates(
        shelf,
        { ...query, search: '', material: '', needed: false, profileId: null },
        context,
      ).flatMap((entry) => entry.materials),
    ),
  ].sort((a, b) => a.localeCompare(b));
  const facts: Facts = {
    parts: parts.data,
    profileName,
    showProfile: foldersOn && profileId === null,
  };
  const shown = listed.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const filtered = searching || material !== '' || needed;

  const sortLabels: Record<string, string> = {
    'name-asc': t`Name, A to Z`,
    'name-desc': t`Name, Z to A`,
    'printed-desc': t`Last printed, newest first`,
    'printed-asc': t`Last printed, oldest first`,
    'time-asc': t`Print time, shortest first`,
    'time-desc': t`Print time, longest first`,
  };

  let body: ReactNode;
  if (plates.length === 0) {
    body = (
      <p className="m-0 max-w-prose text-muted">
        <Trans>No plates yet. A plate is made from a file sliced in your slicer.</Trans>
      </p>
    );
  } else if (listed.length === 0) {
    body = (
      <p className="m-0 max-w-prose text-muted">
        {filtered ? (
          <Trans>No plate fits these filters.</Trans>
        ) : archived ? (
          <Trans>No plate is archived.</Trans>
        ) : (
          <Trans>No plates here.</Trans>
        )}
      </p>
    );
  } else if (showFolders) {
    body = (
      <ul
        aria-label={t`Printer profiles`}
        className={`m-0 list-none p-0 ${view === 'list' ? 'border-rule border-t' : grid(view)}`}
      >
        {folders.map((folder) => (
          <FolderEntry key={folder.id} folder={folder} view={view} />
        ))}
      </ul>
    );
  } else {
    body = (
      <>
        {view === 'list' ? (
          <PlateTable listed={shown} facts={facts} sort={sort} onSort={changeSort} />
        ) : (
          <ul aria-label={t`Plates`} className={`m-0 list-none p-0 ${grid(view)}`}>
            {shown.map((entry) => (
              <PlateCard
                key={entry.plate.id}
                entry={entry}
                large={view === 'large'}
                facts={facts}
              />
            ))}
          </ul>
        )}
        <Pager
          page={page}
          pageSize={PAGE_SIZE}
          total={listed.length}
          onPage={(next) => setPaging({ key: pageKey, page: next })}
        />
      </>
    );
  }

  const folderName = profileId === null || !foldersOn ? null : (profileName(profileId) ?? '…');

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        <SearchBox
          label={folderName === null ? t`Search plates` : t`Search in ${folderName}`}
          value={search}
          onChange={setSearch}
          className="w-full max-w-80"
        />
        {materials.length > 1 && (
          <Select
            labelSize="small"
            label={t`Material`}
            options={[
              { id: '', label: t`All materials` },
              ...materials.map((name) => ({ id: name, label: name })),
            ]}
            value={materials.includes(material) ? material : ''}
            onChange={setMaterial}
          />
        )}
        {canSeeOrders && (
          <Checkbox isSelected={needed} onChange={setNeeded}>
            <Trans>Needed by orders</Trans>
          </Checkbox>
        )}
        <Checkbox isSelected={archived} onChange={setArchived}>
          <Trans>Show archived</Trans>
        </Checkbox>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        {folderName === null ? (
          <h2 className="m-0 font-semibold text-label">
            {showFolders ? <Trans>Printer profiles</Trans> : <Trans>Plates</Trans>}
          </h2>
        ) : (
          <FolderTrail name={folderName} />
        )}
        <div className="flex flex-wrap items-center gap-2">
          {!showFolders && (
            <Select
              label={t`Sort`}
              labelHidden
              options={SORTS.map((option) => ({
                id: sortId(option),
                label: sortLabels[sortId(option)] ?? sortId(option),
              }))}
              value={sortId(sort)}
              onChange={(id) => changeSort(savedSort(id))}
            />
          )}
          <SegmentedControl
            label={t`View`}
            labelHidden
            iconsOnly={device === 'phone'}
            options={[
              { id: 'list', label: t`List`, icon: ListBulleted },
              { id: 'small', label: t`Small cards`, icon: Thumbnail_2 },
              { id: 'large', label: t`Large cards`, icon: Thumbnail_1 },
            ]}
            value={view}
            onChange={(next) => {
              setView(next);
              store(VIEW_KEY, next);
            }}
          />
        </div>
      </div>
      {body}
    </div>
  );
}
