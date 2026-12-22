import { VideoOff, WarningAlt } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { useContext, useId } from 'react';
import type { PrinterView } from '../../app/api.ts';
import { ProgressBar } from '../../ui/ProgressBar.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { CameraView, shownCameras } from '../printer/Cameras.tsx';
import { PrinterTimeSource } from '../printing/PrintTimeSource.tsx';
import { useRepairLine } from '../printing/repairReasons.tsx';
import { FilamentMark, useFilamentWords } from './FilamentMark.tsx';
import { ListSearchContext } from './farmOrder.ts';
import { ModeMark } from './ModeMark.tsx';
import { PrinterPicture, usePrintPicture } from './PrinterPicture.tsx';
import { RestartMark } from './RestartMark.tsx';
import { hasSpoolRunoutMark, SpoolRunoutMark } from './spoolRunout.tsx';
import { OUT_OF_SERVICE_TILE } from './states.tsx';
import { type LegendEntry, useLegendEntries, usePrinterStatus } from './status.ts';
import { describedWith, useWarningSummary, WarningMark } from './WarningMark.tsx';

/**
 * A large card's height on a wide screen, 184 px, so a rack stays an even grid. Only warnings grow it,
 * because their words are never cut.
 */
export const LARGE_HEIGHT = 'desk:h-46';
/** A small card's height: 44 px on a phone for a finger, 40 px with a mouse. */
export const SMALL_HEIGHT = 'h-11 desk:h-10';

/**
 * What a large card says under its name: the state in full (never cut short), the progress and end
 * time of a print, then the reason a pause or a check needs a person, and the file. `stateId` names
 * the hidden line that describes the card's link.
 */
function CardState({
  printer,
  now,
  stateId,
}: {
  printer: PrinterView;
  now: Date;
  stateId: string;
}) {
  const { t } = useLingui();
  const status = usePrinterStatus()(printer, now);
  const warnings = useWarningSummary()(printer);
  const filamentWords = useFilamentWords()(printer);
  const repairLine = useRepairLine()(printer, now);
  const numbers =
    status.percent === null
      ? null
      : status.ends === null
        ? status.percent
        : `${status.percent} · ${status.ends}`;
  return (
    <>
      <span className="text-body">
        <StatusMark
          icon={status.look.icon}
          tone={status.look.tone}
          label={status.look.label}
          truncate={false}
        />
      </span>
      {status.bar !== null && status.progress !== null && (
        <span className="flex min-w-0 items-center gap-3">
          <span className="min-w-0 flex-1">
            <ProgressBar
              size="medium"
              value={status.progress}
              label={t`Progress`}
              overrun={status.bar === 'overrun'}
              paused={status.bar === 'paused'}
              {...(status.bar === 'overrun' ? { valueText: status.text } : {})}
            />
          </span>
          {numbers !== null && (
            <span className="mono inline-flex shrink-0 items-center gap-1 text-body text-muted">
              {numbers}
              {status.ends !== null && <PrinterTimeSource printer={printer} interactive={false} />}
            </span>
          )}
        </span>
      )}
      <span className="mt-auto flex min-w-0 flex-col gap-0.5">
        {hasSpoolRunoutMark(printer) && <SpoolRunoutMark printer={printer} now={now} />}
        {status.filamentNote !== null && (
          <span className="inline-flex min-w-0 items-center gap-1 font-medium text-check text-meta">
            <WarningAlt size={14} aria-hidden="true" className="shrink-0" />
            <span className="truncate">{status.filamentNote}</span>
          </span>
        )}
        {repairLine !== null ? (
          <span className="truncate text-meta text-muted">{repairLine}</span>
        ) : (
          status.checkReason !== null && (
            <span className="truncate text-meta text-muted">{status.checkReason}</span>
          )
        )}
        <RestartMark printer={printer} />
        {warnings !== null && <WarningMark summary={warnings} />}
        {status.file !== null && (
          <span className="truncate text-meta text-muted">{status.file}</span>
        )}
      </span>
      <span id={stateId} className="sr-only">
        {describedWith(status.text, warnings, status.filamentNote === null ? filamentWords : null)}
      </span>
    </>
  );
}

export interface LargeCardProps {
  printer: PrinterView;
  now: Date;
  /** The name of the printer's model, when it has one. */
  model: string | null;
}

/**
 * A printer with room for all of its state: the photo and the model at the top, the state in full
 * (never cut short), the progress and end time of a print, then the reason a pause or a check needs a
 * person, and the file. The whole card is the link to the printer page.
 */
export function LargeCard({ printer, now, model }: LargeCardProps) {
  const search = useContext(ListSearchContext);
  const status = usePrinterStatus()(printer, now);
  const warnings = useWarningSummary()(printer);
  const nameId = useId();
  const stateId = useId();
  const outOfService = status.key === 'out_of_service';
  const picture = usePrintPicture()(printer);
  return (
    <Link
      to="/printers/$printerId"
      params={{ printerId: printer.id }}
      search={search}
      aria-labelledby={nameId}
      aria-describedby={stateId}
      data-out-of-service={outOfService}
      className={`surface flex min-w-0 flex-col gap-2 px-3.5 py-3 no-underline outline-brass-hi hover:bg-surface-hover ${warnings === null ? LARGE_HEIGHT : 'desk:min-h-46'} ${outOfService ? `${OUT_OF_SERVICE_TILE} text-muted` : 'text-text'}`}
    >
      <span className="flex min-w-0 items-center gap-3">
        <PrinterPicture
          printer={printer}
          print={picture}
          className="size-16 shrink-0 rounded-control bg-ground object-contain"
        />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="@container/name flex min-w-0 items-center justify-between gap-2">
            <span id={nameId} className="truncate font-semibold text-label">
              {printer.name}
            </span>
            <span className="inline-flex shrink-0 items-center gap-2">
              <FilamentMark printer={printer} heads="fold" />
              <ModeMark printer={printer} size={16} />
            </span>
          </span>
          {model !== null && <span className="truncate text-meta text-muted">{model}</span>}
        </span>
      </span>
      <CardState printer={printer} now={now} stateId={stateId} />
    </Link>
  );
}

/** The shape of the box of a printer without a camera to show, the shape Moonraker assumes. */
const NO_CAMERA_BOX = { aspectRatio: '4 / 3' };

/**
 * A printer as a very large tile (12.4be): the picture of its first camera across the top, then its
 * name and the large card's lines. The camera plays only while the tile is in the viewport. A
 * printer without a camera to show says so in the picture's place. The whole tile is the link to the
 * printer page, so the picture has no controls of its own.
 */
export function CameraCard({ printer, now }: { printer: PrinterView; now: Date }) {
  const search = useContext(ListSearchContext);
  const status = usePrinterStatus()(printer, now);
  const nameId = useId();
  const stateId = useId();
  const outOfService = status.key === 'out_of_service';
  const { listed, shown } = shownCameras(printer);
  const [camera] = shown;
  return (
    <Link
      to="/printers/$printerId"
      params={{ printerId: printer.id }}
      search={search}
      aria-labelledby={nameId}
      aria-describedby={stateId}
      data-out-of-service={outOfService}
      className={`surface flex min-w-0 flex-col overflow-hidden no-underline outline-brass-hi hover:bg-surface-hover ${outOfService ? `${OUT_OF_SERVICE_TILE} text-muted` : 'text-text'}`}
    >
      {camera === undefined ? (
        <span
          style={NO_CAMERA_BOX}
          className="flex w-full flex-col items-center justify-center gap-2 bg-chrome p-4 text-center text-muted"
        >
          <VideoOff size={20} aria-hidden="true" />
          {listed.length === 0 ? (
            <Trans>The printer lists no camera.</Trans>
          ) : (
            <Trans>The cameras are hidden in the printer settings.</Trans>
          )}
        </span>
      ) : (
        <CameraView
          camera={camera}
          printerId={printer.id}
          access={printer.cameraAccess}
          layout="tile"
        />
      )}
      <span className="flex min-w-0 flex-1 flex-col gap-2 px-3.5 py-3">
        <span className="@container/name flex min-w-0 items-center justify-between gap-2">
          <span id={nameId} className="min-w-0 break-words font-semibold text-label">
            {printer.name}
          </span>
          <span className="inline-flex shrink-0 items-center gap-2">
            <FilamentMark printer={printer} heads="fold" />
            <ModeMark printer={printer} size={16} />
          </span>
        </span>
        <CardState printer={printer} now={now} stateId={stateId} />
      </span>
    </Link>
  );
}

const BAR_COLOURS = { busy: 'bg-busy', paused: 'bg-off', overrun: 'bg-check' } as const;

/**
 * A printer as little as it can be: a state icon and the name, a badge for a pause without filament,
 * and the progress as a line along the bottom. No photo. The full state is the link's name and its
 * tooltip; a phone has no hover, so a tap simply opens the printer.
 */
export function SmallCard({ printer, now }: { printer: PrinterView; now: Date }) {
  const search = useContext(ListSearchContext);
  const { t } = useLingui();
  const status = usePrinterStatus()(printer, now);
  const warnings = useWarningSummary()(printer);
  const outOfService = status.key === 'out_of_service';
  const filamentWords = useFilamentWords()(printer);
  const label = t`${printer.name}: ${describedWith(status.text, warnings, status.filamentNote === null ? filamentWords : null)}`;
  const Icon = status.look.icon;
  const width = status.bar === 'overrun' ? 100 : Math.round((status.progress ?? 0) * 100);
  return (
    <Link
      to="/printers/$printerId"
      params={{ printerId: printer.id }}
      search={search}
      aria-label={label}
      title={label}
      data-out-of-service={outOfService}
      className={`surface relative flex min-w-0 items-center gap-1.5 overflow-hidden rounded-control px-2 no-underline outline-brass-hi hover:bg-surface-hover ${SMALL_HEIGHT} ${outOfService ? `${OUT_OF_SERVICE_TILE} text-muted` : 'text-text'}`}
    >
      <Icon size={16} aria-hidden="true" className={`shrink-0 ${status.look.tone}`} />
      <span className="min-w-0 flex-1 truncate font-semibold">{printer.name}</span>
      {status.filamentNote !== null && (
        <WarningAlt size={14} aria-hidden="true" className="shrink-0 text-check" />
      )}
      {warnings !== null && <WarningMark summary={warnings} compact />}
      <span className="inline-flex shrink-0 items-center gap-1 empty:hidden">
        <FilamentMark printer={printer} heads="worst" size="sm" />
        <ModeMark printer={printer} size={14} />
      </span>
      {status.bar !== null && (
        <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-0.75">
          <span
            className={`block h-full ${BAR_COLOURS[status.bar]}`}
            style={{ width: `${width}%` }}
          />
        </span>
      )}
    </Link>
  );
}

/**
 * What the small cards' icons mean, always in view above the places. A state no printer on the page
 * is in is dimmed, so what is there stands out; hovering it brings it back.
 */
export function Legend({ printers, now }: { printers: PrinterView[]; now: Date }) {
  const { t } = useLingui();
  const entries = useLegendEntries();
  const status = usePrinterStatus();
  const present = new Set<LegendEntry['key']>();
  for (const printer of printers) {
    const { key } = status(printer, now);
    present.add(key);
    // A pause without filament is a pause too.
    if (key === 'no_filament' || key === 'filament_stuck') present.add('paused');
    if (printer.warnings.length > 0) present.add('warning');
  }
  return (
    <ul
      aria-label={t`Icons`}
      className="m-0 grid list-none grid-cols-2 gap-x-4 gap-y-1.5 rounded-surface border border-rule px-3.5 py-2.5 desk:grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))]"
    >
      {entries.map((entry) => {
        const dimmed = !present.has(entry.key);
        return (
          <li
            key={entry.key}
            {...(dimmed ? { 'data-dimmed': 'true' } : {})}
            className={`flex min-w-0 items-center gap-1.5 text-meta text-muted ${dimmed ? 'opacity-40 hover:text-text hover:opacity-100' : ''}`}
          >
            <span aria-hidden="true" className="inline-flex shrink-0 items-center gap-0.5">
              {entry.icons.map(({ icon: Icon, tone }) => (
                <Icon key={`${tone}${Icon.displayName ?? ''}`} size={14} className={tone} />
              ))}
            </span>
            <span className="min-w-0">{entry.label}</span>
            {dimmed && <span className="sr-only">, {t`none on this page`}</span>}
          </li>
        );
      })}
    </ul>
  );
}
