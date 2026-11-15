import { Construction, Tools, WarningAlt } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { useContext, useId } from 'react';
import type { PrinterView } from '../../app/api.ts';
import { imageUrl } from '../../app/models.ts';
import { ProgressBar } from '../../ui/ProgressBar.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { PrinterTimeSource } from '../printing/PrintTimeSource.tsx';
import { ListSearchContext } from './farmOrder.ts';
import { jobThumbnailUrl } from './jobThumbnail.ts';
import { SpoolRunoutMark } from './spoolRunout.tsx';
import { OUT_OF_SERVICE_TILE, useModeLabel } from './states.tsx';
import { type LegendEntry, useLegendEntries, usePrinterStatus } from './status.ts';
import { describedWith, useWarningSummary, WarningMark } from './WarningMark.tsx';

/**
 * A large card's height on a wide screen, 184 px, so a rack stays an even grid. Only warnings grow it,
 * because their words are never cut.
 */
export const LARGE_HEIGHT = 'desk:h-46';
/** A small card's height: 44 px on a phone for a finger, 40 px with a mouse. */
export const SMALL_HEIGHT = 'h-11 desk:h-10';

function ModeMark({ printer, size }: { printer: PrinterView; size: 14 | 16 }) {
  const mode = useModeLabel()(printer.mode);
  if (mode === null || printer.mode === 'out_of_service') return null;
  const Icon = printer.mode === 'manual' ? Tools : Construction;
  return (
    <span title={mode} className="inline-flex shrink-0 items-center text-muted">
      <Icon size={size} aria-hidden="true" />
      <span className="sr-only">{mode}</span>
    </span>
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
  const { t } = useLingui();
  const status = usePrinterStatus()(printer, now);
  const warnings = useWarningSummary()(printer);
  const nameId = useId();
  const stateId = useId();
  const outOfService = status.key === 'out_of_service';
  const picture =
    jobThumbnailUrl(printer) ?? (printer.photo === null ? null : imageUrl(printer.photo.id));
  const numbers =
    status.percent === null
      ? null
      : status.ends === null
        ? status.percent
        : `${status.percent} · ${status.ends}`;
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
        {picture !== null && (
          <img
            src={picture}
            alt=""
            loading="lazy"
            className="size-16 shrink-0 rounded-control bg-ground object-contain"
          />
        )}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center justify-between gap-2">
            <span id={nameId} className="truncate font-semibold text-label">
              {printer.name}
            </span>
            <ModeMark printer={printer} size={16} />
          </span>
          {model !== null && <span className="truncate text-meta text-muted">{model}</span>}
        </span>
      </span>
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
        {printer.spoolRunout != null && <SpoolRunoutMark printer={printer} now={now} />}
        {status.filamentNote !== null && (
          <span className="inline-flex min-w-0 items-center gap-1 font-medium text-check text-meta">
            <WarningAlt size={14} aria-hidden="true" className="shrink-0" />
            <span className="truncate">{status.filamentNote}</span>
          </span>
        )}
        {status.checkReason !== null && (
          <span className="truncate text-meta text-muted">{status.checkReason}</span>
        )}
        {warnings !== null && <WarningMark summary={warnings} />}
        {status.file !== null && (
          <span className="truncate text-meta text-muted">{status.file}</span>
        )}
      </span>
      <span id={stateId} className="sr-only">
        {describedWith(status.text, warnings)}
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
  const label = t`${printer.name}: ${describedWith(status.text, warnings)}`;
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
      <ModeMark printer={printer} size={14} />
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
