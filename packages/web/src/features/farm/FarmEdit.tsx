import {
  Add,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Draggable,
  Edit,
  Move,
  TrashCan,
} from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useId, useRef, useState } from 'react';
import { type DropItem, isTextDropItem, useDrag, useDrop } from 'react-aria-components';
import { type Place, type PrinterView, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { placesQuery, printersQuery } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { Section } from '../../ui/Section.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { ArchiveLink } from '../archive/ArchiveLink.tsx';
import { archivePrintersQuery } from '../archive/queries.ts';
import { AddPrinterDialog } from './AddPrinterDialog.tsx';
import { type Placement, useFarmChanges } from './farmChanges.ts';
import { MoveDialog } from './MoveDialog.tsx';
import { PlaceDialog, type PlaceDialogTarget, usePlaceKindNames } from './PlaceDialog.tsx';
import { type CellSlot, PlaceCells } from './Places.tsx';
import { OUT_OF_SERVICE_TILE, useOutOfServiceLook, usePrinterLook } from './states.tsx';

/** What a dragged printer carries: its id, under a type only this page accepts. */
const PRINTER_DRAG_TYPE = 'application/x-plastic-barrel-printer';

async function draggedPrinter(items: DropItem[]): Promise<string | null> {
  const item = items.find(
    (candidate) => isTextDropItem(candidate) && candidate.types.has(PRINTER_DRAG_TYPE),
  );
  return item !== undefined && isTextDropItem(item) ? item.getText(PRINTER_DRAG_TYPE) : null;
}

/**
 * A printer in edit mode: dragged by the mouse on a wide screen, moved with its Move button
 * anywhere (keyboard, screen reader, phone). The name leads to its settings.
 */
function EditTile({ printer, onMove }: { printer: PrinterView; onMove: () => void }) {
  const { t } = useLingui();
  // The look the farm's tiles give, so heat with no print behind it is not called heating.
  const now = useNow();
  const stateLook = usePrinterLook()(printer, now);
  const broken = useOutOfServiceLook();
  const outOfService = printer.mode === 'out_of_service';
  const look = outOfService ? broken : stateLook;
  const name = printer.name;
  const { dragProps, isDragging } = useDrag({
    getItems: () => [{ [PRINTER_DRAG_TYPE]: printer.id, 'text/plain': printer.name }],
    getAllowedDropOperations: () => ['move'],
  });
  return (
    <div
      {...dragProps}
      data-dragging={isDragging || undefined}
      data-out-of-service={outOfService}
      className={`surface flex h-20 min-w-0 items-center gap-1 py-2 pr-1 pl-3 data-[dragging]:opacity-50 desk:cursor-grab ${outOfService ? OUT_OF_SERVICE_TILE : ''}`}
    >
      <Draggable size={16} aria-hidden="true" className="hidden shrink-0 text-faint desk:block" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <Link
          to="/printers/$printerId/settings"
          params={{ printerId: printer.id }}
          search={{ from: 'farm-edit' }}
          aria-label={t`Settings of ${name}`}
          className="truncate font-semibold text-text no-underline hover:underline"
        >
          {name}
        </Link>
        <StatusMark icon={look.icon} tone={look.tone} label={look.label} className="text-meta" />
      </div>
      <Button variant="quiet" size="icon" aria-label={t`Move ${name}`} onPress={onMove}>
        <Move size={16} aria-hidden="true" />
      </Button>
    </div>
  );
}

/** A cell that takes a dragged printer when it is free. */
function DropCell({ slot, onDrop }: { slot: CellSlot; onDrop: (printerId: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const free = slot.printers.length === 0;
  const { dropProps, isDropTarget } = useDrop({
    ref,
    getDropOperation: (types) => (free && types.has(PRINTER_DRAG_TYPE) ? 'move' : 'cancel'),
    onDrop: async (event) => {
      const id = await draggedPrinter(event.items);
      if (id !== null) onDrop(id);
    },
  });
  return (
    <div
      {...dropProps}
      ref={ref}
      data-cell={`${slot.row}:${slot.column}`}
      data-drop-target={isDropTarget || undefined}
      style={slot.style}
      className={`${slot.className} data-[drop-target]:bg-surface-hover`}
    >
      {free ? (
        <div aria-hidden="true" className="h-20 rounded-surface border border-rule border-dashed" />
      ) : (
        slot.children
      )}
    </div>
  );
}

/** "Unplaced" in edit mode: also where a dragged printer goes to leave its place. */
function UnplacedZone({
  printers,
  renderPrinter,
  onDrop,
}: {
  printers: PrinterView[];
  renderPrinter: (printer: PrinterView) => ReactNode;
  onDrop: (printerId: string) => void;
}) {
  const { t } = useLingui();
  const ref = useRef<HTMLElement>(null);
  const titleId = useId();
  const { dropProps, isDropTarget } = useDrop({
    ref,
    getDropOperation: (types) => (types.has(PRINTER_DRAG_TYPE) ? 'move' : 'cancel'),
    onDrop: async (event) => {
      const id = await draggedPrinter(event.items);
      if (id !== null) onDrop(id);
    },
  });
  return (
    <section
      {...dropProps}
      ref={ref}
      aria-labelledby={titleId}
      data-drop-target={isDropTarget || undefined}
      className="flex min-w-0 flex-col gap-3 rounded-surface data-[drop-target]:bg-surface-hover"
    >
      <h3 id={titleId} className="m-0 font-semibold text-label">
        {t`Unplaced`}
      </h3>
      {printers.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>Every printer has a place.</Trans>
        </p>
      ) : (
        <PlaceCells
          kind="unplaced"
          rows={1}
          columns={printers.length}
          printers={printers}
          renderPrinter={renderPrinter}
        />
      )}
    </section>
  );
}

interface PlaceEditorProps {
  place: Place;
  index: number;
  count: number;
  printers: PrinterView[];
  renderPrinter: (printer: PrinterView) => ReactNode;
  onEdit: () => void;
  onDelete: () => void;
  onReorder: (step: -1 | 1) => void;
  onDrop: (printerId: string, placement: Placement) => void;
  busy: boolean;
}

/** One place with its controls: order, edit and delete, and its cells as drop targets. */
function PlaceEditor({
  place,
  index,
  count,
  printers,
  renderPrinter,
  onEdit,
  onDelete,
  onReorder,
  onDrop,
  busy,
}: PlaceEditorProps) {
  const { t } = useLingui();
  const kinds = usePlaceKindNames();
  const titleId = useId();
  const name = place.name;
  const kind = kinds[place.kind];
  const size = `${place.rows} × ${place.columns}`;

  return (
    <section aria-labelledby={titleId} className="flex min-w-0 max-w-full flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <div className="flex min-w-0 items-baseline gap-3">
          <h3 id={titleId} className="m-0 truncate font-semibold text-label">
            {name}
          </h3>
          <span className="shrink-0 text-meta text-muted">
            {kind} · <span className="mono">{size}</span>
          </span>
        </div>
        <div className="flex items-center">
          <Button
            variant="quiet"
            size="icon"
            aria-label={t`Move ${name} up`}
            isDisabled={index === 0 || busy}
            onPress={() => onReorder(-1)}
          >
            <ArrowUp size={16} aria-hidden="true" />
          </Button>
          <Button
            variant="quiet"
            size="icon"
            aria-label={t`Move ${name} down`}
            isDisabled={index === count - 1 || busy}
            onPress={() => onReorder(1)}
          >
            <ArrowDown size={16} aria-hidden="true" />
          </Button>
          <Button variant="quiet" aria-label={t`Edit ${name}`} onPress={onEdit}>
            <Edit size={16} aria-hidden="true" />
            <Trans>Edit</Trans>
          </Button>
          <Button
            variant="quietDanger"
            size="icon"
            aria-label={t`Delete ${name}`}
            onPress={onDelete}
          >
            <TrashCan size={16} aria-hidden="true" />
          </Button>
        </div>
      </div>
      <PlaceCells
        kind={place.kind}
        rows={place.rows}
        columns={place.columns}
        printers={printers}
        renderPrinter={renderPrinter}
        renderCell={(slot) => (
          <DropCell
            slot={slot}
            onDrop={(id) => onDrop(id, { placeId: place.id, row: slot.row, column: slot.column })}
          />
        )}
      />
    </section>
  );
}

function DeletePlaceDialog({
  place,
  printers,
  onClose,
}: {
  place: Place | null;
  printers: PrinterView[];
  onClose: () => void;
}) {
  const { t } = useLingui();
  const changes = useFarmChanges();
  const name = place?.name ?? '';
  const standing = printers.filter((printer) => place !== null && printer.place?.id === place.id);
  const only = standing[0]?.name ?? '';
  const count = standing.length;
  return (
    <ConfirmDialog
      title={t`Delete ${name}?`}
      isOpen={place !== null}
      onClose={onClose}
      confirmLabel={t`Delete place`}
      confirmIcon={TrashCan}
      onConfirm={() => (place === null ? Promise.resolve(null) : changes.deletePlace(place))}
    >
      <p className="m-0">
        {standing.length === 0 ? (
          <Trans>No printer stands there.</Trans>
        ) : standing.length === 1 ? (
          <Trans>{only} stays on the farm without a place.</Trans>
        ) : (
          t({
            message: plural(count, {
              one: '# printer stays on the farm without a place.',
              other: '# printers stay on the farm without a place.',
            }),
          })
        )}
      </p>
    </ConfirmDialog>
  );
}

/**
 * Setting the farm up (`printers.manage`), away from the page that watches it: places (add,
 * rename, resize, order, delete), new printers, and where each printer stands.
 */
export function FarmEdit() {
  const { t } = useLingui();
  const me = useMe().data;
  const canManage = me != null && can(me, 'printers.manage');
  const api = useApi();
  const printersList = useQuery({ ...printersQuery(api), enabled: canManage });
  const placesList = useQuery({ ...placesQuery(api), enabled: canManage });
  // A list that cannot be read is the same as an empty one here: there is no link to show.
  const archived = useQuery({ ...archivePrintersQuery(api), enabled: canManage }).data?.length ?? 0;
  const changes = useFarmChanges();
  const [adding, setAdding] = useState(false);
  const [placeDialog, setPlaceDialog] = useState<PlaceDialogTarget | null>(null);
  const [deleting, setDeleting] = useState<Place | null>(null);
  const [moving, setMoving] = useState<PrinterView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [reordering, setReordering] = useState(false);

  const back = (
    <Link
      to="/"
      className="inline-flex min-h-11 items-center gap-1.5 self-start text-muted no-underline hover:text-text"
    >
      <ArrowLeft size={16} aria-hidden="true" />
      <Trans>Back to the farm</Trans>
    </Link>
  );

  if (!canManage) {
    return (
      <>
        {back}
        <PageHeader title={t`Edit farm`} />
        <p className="m-0 text-muted">
          <Trans>Changing the farm needs the printers.manage permission.</Trans>
        </p>
      </>
    );
  }

  const loaded = printersList.data !== undefined && placesList.data !== undefined;
  const failed = printersList.isError || placesList.isError;
  const printers = printersList.data ?? [];
  const places = placesList.data ?? [];
  const unplaced = printers
    // A printer whose place is gone (deleted in another tab) is shown here until the list catches up.
    .filter((printer) => printer.place === null || !places.some((p) => p.id === printer.place?.id))
    .sort((a, b) => a.name.localeCompare(b.name));
  const renderPrinter = (printer: PrinterView) => (
    <EditTile printer={printer} onMove={() => setMoving(printer)} />
  );

  async function drop(printerId: string, placement: Placement) {
    const printer = printers.find((candidate) => candidate.id === printerId);
    if (printer === undefined) return;
    const same =
      placement === null
        ? printer.place === null
        : printer.place?.id === placement.placeId &&
          printer.place.row === placement.row &&
          printer.place.column === placement.column;
    if (same) return;
    setProblem(await changes.movePrinter(printer, placement));
  }

  async function reorder(index: number, step: -1 | 1) {
    setReordering(true);
    setProblem(await changes.reorder(places, index, step));
    setReordering(false);
  }

  return (
    <>
      {back}
      <PageHeader
        title={t`Edit farm`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {archived > 0 && <ArchiveLink count={archived} />}
            <Button onPress={() => setAdding(true)}>
              <Add size={16} aria-hidden="true" />
              <Trans>Add printer</Trans>
            </Button>
          </div>
        }
      />
      {failed && (
        <Alert tone="error">
          <Trans>Could not load the farm. Try again in a moment.</Trans>
        </Alert>
      )}
      <Section
        divider={false}
        title={t`Places`}
        aside={
          <Button onPress={() => setPlaceDialog({ kind: 'add' })}>
            <Add size={16} aria-hidden="true" />
            <Trans>Add place</Trans>
          </Button>
        }
      >
        <p className="m-0 max-w-prose text-muted">
          <Trans>
            Drag a printer to a free cell, or use its Move button. Printers keep running while you
            move them here.
          </Trans>
        </p>
        {problem !== null && <Alert tone="error">{problem}</Alert>}
        {loaded ? (
          <div className="flex flex-col gap-8">
            {places.length === 0 && (
              <p className="m-0 text-muted">
                <Trans>No places yet. Add the racks, tables and floor spots of the farm.</Trans>
              </p>
            )}
            {places.map((place, index) => (
              <PlaceEditor
                key={place.id}
                place={place}
                index={index}
                count={places.length}
                printers={printers.filter((printer) => printer.place?.id === place.id)}
                renderPrinter={renderPrinter}
                onEdit={() => setPlaceDialog({ kind: 'edit', place })}
                onDelete={() => setDeleting(place)}
                onReorder={(step) => void reorder(index, step)}
                onDrop={(id, placement) => void drop(id, placement)}
                busy={reordering}
              />
            ))}
            <UnplacedZone
              printers={unplaced}
              renderPrinter={renderPrinter}
              onDrop={(id) => void drop(id, null)}
            />
          </div>
        ) : (
          !failed && (
            <p role="status" className="m-0 text-muted">
              <Trans>Loading the farm…</Trans>
            </p>
          )
        )}
      </Section>
      <AddPrinterDialog
        isOpen={adding}
        places={places}
        printers={printers}
        onClose={() => setAdding(false)}
      />
      <PlaceDialog target={placeDialog} printers={printers} onClose={() => setPlaceDialog(null)} />
      <DeletePlaceDialog place={deleting} printers={printers} onClose={() => setDeleting(null)} />
      <MoveDialog
        printer={moving}
        places={places}
        printers={printers}
        onClose={() => setMoving(null)}
      />
    </>
  );
}
