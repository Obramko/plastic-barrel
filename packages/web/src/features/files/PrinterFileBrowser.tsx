import {
  ChevronRight,
  Copy,
  DocumentImport,
  Folder,
  FolderDetails,
  FolderMoveTo,
  FolderParent,
  FolderShared,
  Grid,
  Link as LinkIcon,
  ListBulleted,
  PlayOutline,
  Time,
  WarningAlt,
} from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, type RefObject, useEffect, useRef, useState } from 'react';
import { Button as AriaButton, Link } from 'react-aria-components';
import { errorMessage, useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { useDevice } from '../../app/device.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { Select } from '../../ui/Select.tsx';
import { useDuration } from './describe.tsx';
import { FileThumb } from './FilesNeedingAttention.tsx';
import { FolderDrawing } from './FolderDrawing.tsx';
import { type FileSort, savedFileSort, sortFiles } from './fileSort.ts';
import { LinkFileDialog } from './LinkFileDialog.tsx';
import {
  folderPicturesQuery,
  importPrinterFiles,
  PRINTER_FILES_KEY,
  type PrinterFolderFile,
  printerFolderQuery,
  UPLOADS_KEY,
  waitingUploadsQuery,
} from './queries.ts';
import { ThumbnailZoom, ZoomButton } from './ThumbnailZoom.tsx';
import { useSize } from './VersionFiles.tsx';

const VIEW_KEY = 'pb.printerFiles.view';
const SORT_KEY = 'pb.printerFiles.sort';

type View = 'list' | 'cards';

/** The view this device last chose; storage may be off, so a failure means the list. */
function savedView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === 'cards' ? 'cards' : 'list';
  } catch {
    return 'list';
  }
}

function saveView(view: View): void {
  try {
    localStorage.setItem(VIEW_KEY, view);
  } catch {
    // The choice then lasts until the page closes.
  }
}

/** The order this device last chose; storage may be off, so a failure means the newest first. */
function storedSort(): FileSort {
  try {
    return savedFileSort(localStorage.getItem(SORT_KEY));
  } catch {
    return 'newest';
  }
}

function saveSort(sort: FileSort): void {
  try {
    localStorage.setItem(SORT_KEY, sort);
  } catch {
    // The choice then lasts until the page closes.
  }
}

export interface PrinterFileBrowserProps {
  printerId: string;
  printerName: string;
  /** The Files tab, the import dialog, or the plate picker. */
  mode: 'manage' | 'import' | 'pick';
  /** Pick: a recorded file chooses its plate. */
  onChoosePlate?: (plateId: string) => void;
  /** Manage and pick: offers "Print once" on a file that belongs to no plate. */
  onPrintOnce?: (file: { path: string; sizeBytes: number; modifiedAt: string }) => void;
  /** After "Link the file" made a version. */
  onLinked?: (versionId: string) => void;
  /** Import: Cancel, and the last file linked. */
  onClose?: () => void;
}

/** Imports files one request at a time, then opens "Link the file" for each in turn. */
function useFileImport(props: PrinterFileBrowserProps) {
  const { printerId, printerName, onLinked, onClose } = props;
  const { t } = useLingui();
  const api = useApi();
  const client = useQueryClient();
  const [queue, setQueue] = useState<string[]>([]);
  const [problems, setProblems] = useState<string[]>([]);
  const [fetching, setFetching] = useState<ReadonlySet<string>>(new Set());
  const started = useRef(false);

  function problemOf(path: string, error: string): string {
    const name = path.slice(path.lastIndexOf('/') + 1);
    switch (error) {
      case 'not_found':
        return t`${name} is no longer on ${printerName}.`;
      case 'unavailable':
        return t`${printerName} did not send ${name}.`;
      default:
        return t`${name} is not a gcode file the manager can read.`;
    }
  }

  async function start(paths: string[]): Promise<void> {
    // The printer may take many seconds over a file, and a person presses again meanwhile.
    if (started.current) return;
    started.current = true;
    setFetching(new Set(paths));
    setProblems([]);
    const notes: string[] = [];
    const waiting: string[] = [];
    try {
      const answer = await importPrinterFiles(api, printerId, paths);
      for (const entry of answer) {
        if ('error' in entry) {
          if (entry.error !== 'cancelled') notes.push(problemOf(entry.path, entry.error));
        } else if (entry.result.kind === 'waiting') waiting.push(entry.result.upload.id);
        else if (entry.result.kind === 'already') {
          const { plateName, versionNumber } = entry.result;
          notes.push(t`This file is version ${versionNumber} of “${plateName}” already.`);
        }
      }
    } catch (error) {
      notes.push(
        (error instanceof Error ? error.message : null) ?? t`Could not import from ${printerName}.`,
      );
    }
    started.current = false;
    setFetching(new Set());
    setProblems(notes);
    setQueue(waiting);
    void client.invalidateQueries({ queryKey: UPLOADS_KEY });
    if (waiting.length === 0 && notes.length === 0) onClose?.();
  }

  function next(result: { versionId: string } | null): void {
    if (result !== null) onLinked?.(result.versionId);
    void client.invalidateQueries({ queryKey: PRINTER_FILES_KEY });
    const rest = queue.slice(1);
    setQueue(rest);
    if (rest.length === 0) onClose?.();
  }

  const dialog =
    queue[0] === undefined ? null : (
      <LinkFileDialog key={queue[0]} uploadId={queue[0]} onDone={next} />
    );
  return { start, fetching, problems, dialog };
}

const ROW = 'border-rule border-b';
const FILE_GRID =
  'grid grid-cols-[2.5rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2 desk:grid-cols-[2.5rem_minmax(0,1fr)_minmax(0,1fr)]';

/** Whether the element has come on screen; without `IntersectionObserver` it counts as seen. */
function useSeen(ref: RefObject<Element | null>): boolean {
  const [seen, setSeen] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (seen || ref.current === null) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
    });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [ref, seen]);
  return seen;
}

/**
 * A folder's card picture: what is inside, in a drawn folder; the plain icon without pictures. It
 * asks only once the card is on screen, as a printer answers slowly and the open folder comes first.
 */
function FolderPictures({ printerId, path }: { printerId: string; path: string }) {
  const place = useRef<HTMLSpanElement>(null);
  const seen = useSeen(place);
  const pictures = useQuery({ ...folderPicturesQuery(useApi(), printerId, path), enabled: seen });
  return (
    <span ref={place} className="flex size-full items-center justify-center">
      <FolderDrawing urls={pictures.data ?? []} />
    </span>
  );
}

/** A folder or "Up a folder": a whole row or card that opens it. */
function FolderEntry({
  view,
  icon,
  name,
  detail,
  mark,
  leaf = false,
  onOpen,
}: {
  view: View;
  icon: ReactNode;
  name: ReactNode;
  detail?: ReactNode;
  mark?: ReactNode;
  /** "Up a folder" leads back, so its row has no arrow onward. */
  leaf?: boolean;
  onOpen: () => void;
}) {
  if (view === 'cards') {
    return (
      <li className="surface flex flex-col">
        <AriaButton
          onPress={onOpen}
          className="flex h-full flex-col gap-2 rounded-surface p-2.5 text-left outline-none hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          <span className="flex aspect-[4/3] items-center justify-center rounded-control bg-field p-1 text-muted">
            {icon}
          </span>
          <span className="font-medium">{name}</span>
          {detail !== undefined && <span className="text-meta text-muted">{detail}</span>}
          {mark}
        </AriaButton>
      </li>
    );
  }
  return (
    <li className={ROW}>
      <AriaButton
        onPress={onOpen}
        className={`${FILE_GRID} min-h-15 w-full py-2.5 text-left outline-none hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-2`}
      >
        <span aria-hidden="true" />
        <span className="flex min-w-0 items-center gap-3">
          <span className="flex w-11 shrink-0 justify-center text-muted">{icon}</span>
          <span className="flex min-w-0 flex-col">
            <span className="font-medium">{name}</span>
            {detail !== undefined && <span className="text-meta text-muted">{detail}</span>}
          </span>
        </span>
        <span
          className={`col-start-2 items-center justify-between gap-3 desk:col-start-3 desk:flex ${mark === undefined ? 'hidden' : 'flex'}`}
        >
          <span>{mark}</span>
          {!leaf && (
            <ChevronRight size={16} aria-hidden="true" className="hidden text-muted desk:block" />
          )}
        </span>
      </AriaButton>
    </li>
  );
}

function Mark({ tone, children }: { tone: 'brass' | 'done' | 'check'; children: ReactNode }) {
  const tones = {
    brass: 'bg-brass-tint text-brass-hi',
    done: 'bg-done/10 text-done',
    check: 'bg-check/10 text-check',
  };
  return (
    <span
      className={`inline-flex min-h-7 max-w-full items-center gap-1.5 rounded-full px-3 text-meta [&>svg]:shrink-0 ${tones[tone]}`}
    >
      {children}
    </span>
  );
}

/** A file's picture with its zoom button, whose hit area reaches past the picture's corner. */
function Picture({
  file,
  large,
  onZoom,
}: {
  file: PrinterFolderFile;
  large: boolean;
  onZoom: () => void;
}) {
  const { t } = useLingui();
  const { name } = file;
  return (
    <span className={`relative shrink-0 ${large ? 'block' : 'inline-flex'}`}>
      {large ? (
        <span className="flex aspect-[4/3] items-center justify-center overflow-hidden rounded-control border border-rule bg-field text-muted">
          {file.thumbnailUrl === null ? (
            <Folder size={32} aria-hidden="true" className="invisible" />
          ) : (
            <img src={file.thumbnailUrl} alt="" className="size-full object-contain" />
          )}
        </span>
      ) : (
        <FileThumb url={file.thumbnailUrl} />
      )}
      {file.thumbnailUrl !== null && (
        <ZoomButton
          label={t`Zoom ${name}`}
          onPress={onZoom}
          className={large ? 'right-0 bottom-0' : '-right-4 -bottom-4'}
        />
      )}
    </span>
  );
}

/** What a file is to the manager, and what a person may do with it here. */
function FileStatus({
  file,
  props,
  waiting,
  canImport,
  canMove,
  canPrint,
  fetching,
  busy,
  onLink,
  onMove,
  onCopy,
}: {
  file: PrinterFolderFile;
  props: PrinterFileBrowserProps;
  waiting: boolean;
  canImport: boolean;
  canMove: boolean;
  canPrint: boolean;
  /** This file is coming from the printer. */
  fetching: boolean;
  /** Some file is: the manager imports one request at a time. */
  busy: boolean;
  onLink: () => void;
  onMove: () => void;
  onCopy: () => void;
}) {
  const { t } = useLingui();
  const { recorded, wanted } = file;
  const { mode, onChoosePlate, onPrintOnce, printerName } = props;
  if (recorded !== null) {
    const { plateName, versionNumber } = recorded;
    const label = file.adopted
      ? t`${plateName}, v${versionNumber}, imported`
      : t`${plateName}, v${versionNumber}`;
    return (
      <div className="flex min-w-0 flex-col items-start gap-2">
        {mode === 'pick' ? (
          <AriaButton
            onPress={() => onChoosePlate?.(recorded.plateId)}
            className="max-w-full rounded-full outline-none focus-visible:outline-2"
          >
            <Mark tone="done">
              <LinkIcon size={14} aria-hidden="true" />
              {label}
            </Mark>
          </AriaButton>
        ) : (
          <Mark tone="done">
            <LinkIcon size={14} aria-hidden="true" />
            {label}
          </Mark>
        )}
        {wanted !== null && mode === 'manage' && (
          <>
            <p className="m-0 min-w-0 text-check text-meta">
              <WarningAlt size={14} aria-hidden="true" className="mr-1.5 inline align-[-2px]" />
              <Trans>Not where the manager would put it:</Trans>{' '}
              <span className="font-mono [overflow-wrap:anywhere]">{wanted}</span>
            </p>
            {canMove && (
              <div className="flex max-w-full flex-wrap gap-2 [&>button]:max-w-full [&>button]:whitespace-normal">
                <Button onPress={onMove}>
                  <FolderMoveTo size={16} aria-hidden="true" />
                  <Trans>Move</Trans>
                </Button>
                <Button variant="quiet" onPress={onCopy}>
                  <Copy size={16} aria-hidden="true" />
                  <Trans>Copy there</Trans>
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    );
  }
  if (waiting) {
    return (
      <Mark tone="check">
        <Time size={14} aria-hidden="true" />
        <Trans>waits in Files that need attention</Trans>
      </Mark>
    );
  }
  const offers = mode !== 'import';
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <span className="text-meta text-muted">
        <Trans>not linked</Trans>
      </span>
      {offers && (canImport || (canPrint && onPrintOnce !== undefined)) && (
        <div className="flex max-w-full flex-wrap gap-2 [&>button]:max-w-full [&>button]:whitespace-normal">
          {canImport && (
            <Button isPending={fetching} isDisabled={busy && !fetching} onPress={onLink}>
              {!fetching && <LinkIcon size={16} aria-hidden="true" />}
              {fetching ? t`Fetching the file from ${printerName}…` : t`Link to a plate…`}
            </Button>
          )}
          {canPrint && onPrintOnce !== undefined && (
            <Button
              variant="quiet"
              isDisabled={fetching}
              onPress={() =>
                onPrintOnce({
                  path: file.path,
                  sizeBytes: file.sizeBytes,
                  modifiedAt: file.modifiedAt,
                })
              }
            >
              <PlayOutline size={16} aria-hidden="true" />
              <Trans>Print once</Trans>
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * A printer's files, one folder at a time (screens README 5b and 11): the Files tab, the import
 * dialog and the plate picker use this same browser.
 */
export function PrinterFileBrowser(props: PrinterFileBrowserProps) {
  const { printerId, printerName, mode, onClose } = props;
  const { t, i18n } = useLingui();
  const api = useApi();
  const client = useQueryClient();
  const dates = useDates();
  const size = useSize();
  const duration = useDuration();
  const device = useDevice();
  const me = useMe().data;
  const [dir, setDir] = useState('');
  const [view, setView] = useState<View>(savedView);
  const [sort, setSort] = useState<FileSort>(storedSort);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [zoomed, setZoomed] = useState<PrinterFolderFile | null>(null);
  const [moving, setMoving] = useState<PrinterFolderFile | null>(null);
  const [importingTicked, setImportingTicked] = useState(false);
  const folder = useQuery(printerFolderQuery(api, printerId, dir));
  const waiting = useQuery(waitingUploadsQuery(api));
  const importer = useFileImport(props);
  const copy = useMutation({
    mutationFn: async (path: string) => {
      const { error } = await api.POST('/api/printers/{id}/gcode-files/copy', {
        params: { path: { id: printerId } },
        body: { path },
      });
      if (error !== undefined) throw new Error(errorMessage(error) ?? t`The file was not copied.`);
    },
    onSuccess: () => client.invalidateQueries({ queryKey: PRINTER_FILES_KEY }),
  });

  const canImport = me != null && can(me, 'files.upload') && can(me, 'files.confirm');
  const canMove = me != null && can(me, 'files.confirm');
  const canPrint = me != null && can(me, 'prints.start');
  const canTick = canImport && mode !== 'pick';
  const shared = folder.data?.sharedFolder ?? null;
  const folderPrinters = shared === null ? [] : [shared.owner, ...shared.sharers];
  const others = new Intl.ListFormat(i18n.locale, { type: 'conjunction' }).format(
    folderPrinters.filter(({ id }) => id !== printerId).map(({ name }) => name),
  );
  const folderIds = new Set([printerId, ...folderPrinters.map(({ id }) => id)]);
  const waitingPaths = new Set(
    (waiting.data ?? []).flatMap((upload) =>
      upload.sourcePrinterId !== null &&
      folderIds.has(upload.sourcePrinterId) &&
      upload.sourcePath !== null
        ? [upload.sourcePath]
        : [],
    ),
  );
  const parts = dir === '' ? [] : dir.split('/');
  // The manager's own folder leads; the rest keep the printer's order.
  const folders = (folder.data?.folders ?? []).toSorted(
    (a, b) => Number(b.managed) - Number(a.managed),
  );
  const count = ticked.size;
  const busy = importer.fetching.size > 0;
  const importLabel = t({
    message: plural(count, { one: 'Import # file', other: 'Import # files' }),
  });
  const fetchingCount = importer.fetching.size;
  const fetchingLabel =
    fetchingCount === 1
      ? t`Fetching the file from ${printerName}…`
      : t({
          message: plural(fetchingCount, {
            one: `Fetching # file from ${printerName}…`,
            other: `Fetching # files from ${printerName}…`,
          }),
        });
  const readAt = dates.format(new Date(folder.dataUpdatedAt), {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });

  const sortOptions = [
    { id: 'newest' as const, label: t({ message: 'Newest', context: 'files sorted' }) },
    { id: 'name' as const, label: t({ message: 'Name', context: 'files sorted' }) },
    { id: 'time' as const, label: t({ message: 'Print time', context: 'files sorted' }) },
  ];

  function changeSort(next: FileSort): void {
    setSort(next);
    saveSort(next);
  }

  function open(next: string): void {
    setDir(next);
    setTicked(new Set());
  }

  function tick(path: string, on: boolean): void {
    const next = new Set(ticked);
    if (on) next.add(path);
    else next.delete(path);
    setTicked(next);
  }

  async function importTicked(): Promise<void> {
    setImportingTicked(true);
    await importer.start([...ticked]);
    setImportingTicked(false);
    setTicked(new Set());
  }

  async function move(file: PrinterFolderFile): Promise<string | null> {
    const { error } = await api.POST('/api/printers/{id}/gcode-files/move', {
      params: { path: { id: printerId } },
      body: { path: file.path },
    });
    if (error !== undefined) return errorMessage(error) ?? t`The file was not moved.`;
    await client.invalidateQueries({ queryKey: PRINTER_FILES_KEY });
    return null;
  }

  function fileEntry(file: PrinterFolderFile) {
    const when = dates.format(new Date(file.modifiedAt), { day: 'numeric', month: 'short' });
    const slicer = file.slicer ?? t`slicer unknown`;
    const fileSize = size(file.sizeBytes);
    const time = file.estimatedTimeS === null ? null : duration(file.estimatedTimeS);
    const isWaiting = waitingPaths.has(file.path);
    const tickable = canTick && file.recorded === null && !isWaiting;
    const { name } = file;
    const box = tickable && (
      <Checkbox
        aria-label={t`Import ${name}`}
        isSelected={ticked.has(file.path)}
        isDisabled={busy}
        onChange={(on) => tick(file.path, on)}
      />
    );
    const status = (
      <FileStatus
        file={file}
        props={props}
        waiting={isWaiting}
        canImport={canImport}
        canMove={canMove}
        canPrint={canPrint}
        fetching={importer.fetching.has(file.path)}
        busy={busy}
        onLink={() => void importer.start([file.path])}
        onMove={() => setMoving(file)}
        onCopy={() => copy.mutate(file.path)}
      />
    );
    const details = (
      <span className="text-meta text-muted">
        {time === null
          ? `${slicer}, ${when}, ${fileSize}`
          : `${slicer}, ${when}, ${fileSize}, ${time}`}
      </span>
    );
    if (view === 'cards') {
      return (
        <li key={file.path} className="surface relative flex flex-col gap-2 p-2.5">
          <Picture file={file} large onZoom={() => setZoomed(file)} />
          {tickable && <span className="absolute top-3.5 left-3.5">{box}</span>}
          <span className="font-mono [overflow-wrap:anywhere]">{file.name}</span>
          {details}
          {status}
        </li>
      );
    }
    return (
      <li key={file.path} className={`${ROW} ${FILE_GRID} py-3`}>
        <span className="flex justify-center">{box}</span>
        <span className="flex min-w-0 items-center gap-3">
          <Picture file={file} large={false} onZoom={() => setZoomed(file)} />
          <span className="flex min-w-0 flex-col">
            <span className="font-mono [overflow-wrap:anywhere]">{file.name}</span>
            {details}
          </span>
        </span>
        <div className="col-start-2 min-w-0 desk:col-start-3">{status}</div>
      </li>
    );
  }

  const importButton = (
    <Button
      variant="brass"
      isPending={importingTicked}
      isDisabled={!importingTicked && (count === 0 || busy)}
      onPress={() => void importTicked()}
    >
      {!importingTicked && <DocumentImport size={16} aria-hidden="true" />}
      {importingTicked ? fetchingLabel : importLabel}
    </Button>
  );

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {mode === 'manage' && (
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="m-0 font-semibold text-label">{t`Files on ${printerName}`}</h2>
            {folder.isSuccess && (
              <p className="m-0 text-meta text-muted">
                {/* A shared folder may have been read through another of its printers. */}
                {shared === null ? t`Read from ${printerName} at ${readAt}` : t`Read at ${readAt}`}
              </p>
            )}
          </div>
          {(count > 0 || importingTicked) && importButton}
        </div>
      )}
      {importer.problems.length > 0 && (
        <Alert tone="error">
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {importer.problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </Alert>
      )}
      {copy.isError && <Alert tone="error">{copy.error.message}</Alert>}
      {shared !== null && (
        <p className="m-0 flex items-start gap-1.5 text-meta text-muted">
          <FolderShared size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
          {t`Shared folder: the same files are on ${others}.`}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label={t`Folder`} className="flex min-w-0 flex-wrap items-center gap-1.5">
          {parts.length === 0 ? (
            <span className="font-medium font-mono">gcodes</span>
          ) : (
            <Link onPress={() => open('')} className="cursor-pointer font-mono text-brass-hi">
              gcodes
            </Link>
          )}
          {parts.map((part, index) => {
            const path = parts.slice(0, index + 1).join('/');
            return (
              <span key={path} className="flex items-center gap-1.5">
                <ChevronRight size={14} aria-hidden="true" className="text-muted" />
                {index === parts.length - 1 ? (
                  <span aria-current="page" className="font-medium font-mono">
                    {part}
                  </span>
                ) : (
                  <Link
                    onPress={() => open(path)}
                    className="cursor-pointer font-mono text-brass-hi"
                  >
                    {part}
                  </Link>
                )}
              </span>
            );
          })}
        </nav>
        <div className="flex w-full min-w-0 items-center gap-2 desk:w-auto">
          {device === 'computer' ? (
            <SegmentedControl
              label={t`Sort files`}
              labelHidden
              options={sortOptions}
              value={sort}
              onChange={changeSort}
            />
          ) : (
            <Select
              className="min-w-0 flex-1"
              label={t`Sort files`}
              labelHidden
              options={sortOptions}
              value={sort}
              onChange={(next) => changeSort(next as FileSort)}
            />
          )}
          <SegmentedControl
            label={t`View`}
            labelHidden
            options={[
              { id: 'list', label: t`List`, icon: ListBulleted },
              { id: 'cards', label: t`Cards`, icon: Grid },
            ]}
            value={view}
            onChange={(next) => {
              setView(next);
              saveView(next);
            }}
          />
        </div>
      </div>
      {folder.isPending && (
        <p role="status" className="m-0 text-muted">
          <Trans>Reading the folder…</Trans>
        </p>
      )}
      {folder.isError && (
        <Alert tone="error">{t`${printerName} cannot be asked for its files right now.`}</Alert>
      )}
      {folder.isSuccess && (
        <ul
          className={`m-0 list-none p-0 ${view === 'cards' ? 'grid grid-cols-2 gap-3 desk:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))]' : `border-rule border-t`}`}
        >
          {parts.length > 0 && (
            <FolderEntry
              view={view}
              icon={<FolderParent size={view === 'cards' ? 32 : 24} aria-hidden="true" />}
              name={<Trans>Up a folder</Trans>}
              leaf
              onOpen={() => open(parts.slice(0, -1).join('/'))}
            />
          )}
          {folders.map(({ name, managed }) => (
            <FolderEntry
              key={name}
              view={view}
              icon={
                managed ? (
                  <FolderDetails
                    size={view === 'cards' ? 32 : 24}
                    aria-hidden="true"
                    data-folder="managed"
                    className="text-brass-hi"
                  />
                ) : view === 'cards' ? (
                  <FolderPictures
                    printerId={printerId}
                    path={dir === '' ? name : `${dir}/${name}`}
                  />
                ) : (
                  <Folder size={24} aria-hidden="true" />
                )
              }
              name={name}
              {...(managed ? { detail: <Trans>where the manager puts its files</Trans> } : {})}
              {...(managed ? { mark: <Mark tone="brass">{t`the manager’s folder`}</Mark> } : {})}
              onOpen={() => open(dir === '' ? name : `${dir}/${name}`)}
            />
          ))}
          {sortFiles(folder.data.files, sort, i18n.locale).map(fileEntry)}
        </ul>
      )}
      {folder.isSuccess && folder.data.folders.length + folder.data.files.length === 0 && (
        <p className="m-0 text-muted">
          <Trans>This folder is empty.</Trans>
        </p>
      )}
      {canTick && mode === 'manage' && folder.isSuccess && folder.data.files.length > 0 && (
        <p className="m-0 text-meta text-muted">
          {t`Import copies a file into the manager; nothing on ${printerName} changes. Each file then opens “Link the file” in turn.`}
        </p>
      )}
      {mode === 'import' && (
        <>
          <p className="m-0 text-meta text-muted">
            {t`Nothing on ${printerName} changes. Each file then opens “Link the file” in turn.`}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="quiet" onPress={() => onClose?.()}>
              <Trans>Cancel</Trans>
            </Button>
            {importButton}
          </div>
        </>
      )}
      {zoomed?.thumbnailUrl != null && (
        <ThumbnailZoom
          name={zoomed.name}
          url={zoomed.thumbnailUrl}
          onClose={() => setZoomed(null)}
        />
      )}
      {moving !== null && (
        <ConfirmDialog
          title={t`Move the file on ${printerName}?`}
          isOpen
          tone="brass"
          confirmLabel={t`Move`}
          confirmIcon={FolderMoveTo}
          onClose={() => setMoving(null)}
          onConfirm={() => move(moving)}
        >
          <dl className="m-0 mb-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
            <dt>
              <Trans>From</Trans>
            </dt>
            <dd className="m-0 font-mono [overflow-wrap:anywhere] text-text">{moving.path}</dd>
            <dt>
              <Trans>To</Trans>
            </dt>
            <dd className="m-0 font-mono [overflow-wrap:anywhere] text-text">{moving.wanted}</dd>
          </dl>
          <p className="m-0">
            {t`${printerName} renames the file. Prints started from ${printerName}’s screen with the old name will not find it. “Copy there” keeps the old file and puts a copy at the new path instead.`}
          </p>
          {shared !== null && (
            <p className="m-0 mt-3">{t`The file moves on ${others} too, as they share this folder.`}</p>
          )}
        </ConfirmDialog>
      )}
      {importer.dialog}
    </div>
  );
}
