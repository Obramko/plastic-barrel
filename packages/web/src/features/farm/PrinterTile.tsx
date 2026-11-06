import { Construction, Time, Tools, WarningAlt } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { useId } from 'react';
import type { PrinterView } from '../../app/api.ts';
import { imageUrl } from '../../app/models.ts';
import { ProgressBar } from '../../ui/ProgressBar.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { overrunS, pausedFilamentStuck, pausedWithoutFilament } from './attention.ts';
import {
  OUT_OF_SERVICE_TILE,
  useModeLabel,
  useOutOfServiceLook,
  usePrinterLook,
} from './states.tsx';
import { useTimeText } from './time.ts';
import { describedWith, useWarningSummary, WarningMark } from './WarningMark.tsx';

/** The fixed height of a tile, 96 px; an empty cell beside one keeps it too. */
export const TILE_HEIGHT = 'h-24';

export interface PrinterTileProps {
  printer: PrinterView;
  now: Date;
}

/**
 * One printer in its cell: two lines of a fixed height, so a rack reads as a grid at a glance. The
 * first line is the name, the second the state, or the progress and end time of a print; the photo,
 * when the printer has one, sits beside them at 56 px. Words are in label size, numbers in body size,
 * to be read from a step back. A pause gets a third line with its reason when there is one to tell
 * (no filament), in the same height with less padding. A printer out of service shows only that, in
 * red, on a shaded tile. The whole tile is the link to the printer page.
 */
export function PrinterTile({ printer, now }: PrinterTileProps) {
  const { t } = useLingui();
  const time = useTimeText();
  const look = usePrinterLook()(printer, now);
  const broken = useOutOfServiceLook();
  const mode = useModeLabel()(printer.mode);
  const warnings = useWarningSummary()(printer);
  const nameId = useId();
  const stateId = useId();
  const { progress } = printer.snapshot.job;
  const over = overrunS(printer, now);
  const outOfService = printer.mode === 'out_of_service';
  const printingLine = !outOfService && printer.state === 'printing' && printer.needsCheck === null;
  const ModeIcon = printer.mode === 'manual' ? Tools : Construction;
  const noFilament = !outOfService && printer.needsCheck === null && pausedWithoutFilament(printer);
  const stuck = !outOfService && printer.needsCheck === null && pausedFilamentStuck(printer);
  const percent = progress === null ? null : `${Math.round(progress * 100)}%`;
  const extras = noFilament || stuck || warnings !== null;

  let state = <StatusMark icon={look.icon} tone={look.tone} label={look.label} />;
  let stateText = look.label;
  if (outOfService) {
    stateText = broken.label;
    state = <StatusMark icon={broken.icon} tone={broken.tone} label={broken.label} />;
  } else if (printer.needsCheck !== null) {
    stateText = t`Needs a check`;
    state = <StatusMark icon={WarningAlt} tone="text-check" label={stateText} />;
  } else if (printingLine) {
    stateText = over === null ? look.label : time.pastEstimate(over);
    const end =
      over !== null ? (
        <span className="inline-flex items-center gap-1 text-check">
          <Time size={16} aria-hidden="true" />+{time.duration(over)}
        </span>
      ) : printer.endsAt === null ? null : (
        <span className="text-text">{time.clock(new Date(printer.endsAt), now)}</span>
      );
    state = (
      <span className="flex w-full min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1">
          <ProgressBar
            value={progress ?? 1}
            label={t`Progress`}
            overrun={over !== null}
            {...(over === null ? {} : { valueText: stateText })}
          />
        </span>
        <span className="mono inline-flex shrink-0 gap-2 text-body text-muted">
          {percent !== null && <span>{percent}</span>}
          {end}
        </span>
      </span>
    );
  } else if (noFilament || stuck) {
    stateText = noFilament ? t`Paused, no filament` : t`Paused, filament stuck`;
    state = (
      <span className="flex w-full min-w-0 items-center justify-between gap-2">
        <StatusMark icon={look.icon} tone={look.tone} label={look.label} />
        {percent !== null && <span className="mono shrink-0 text-body text-muted">{percent}</span>}
      </span>
    );
  }

  return (
    <Link
      to="/printers/$printerId"
      params={{ printerId: printer.id }}
      aria-labelledby={nameId}
      aria-describedby={stateId}
      data-out-of-service={outOfService}
      className={`surface flex ${TILE_HEIGHT} min-w-0 items-center gap-3 ${extras ? 'px-4 py-3' : 'p-4'} no-underline outline-brass-hi hover:bg-surface-hover ${outOfService ? `${OUT_OF_SERVICE_TILE} text-muted` : 'text-text'}`}
    >
      {printer.photo !== null && (
        <img
          src={imageUrl(printer.photo.id)}
          alt=""
          loading="lazy"
          className="size-14 shrink-0 rounded-control bg-ground object-contain"
        />
      )}
      <span className="flex h-full min-w-0 flex-1 flex-col justify-between">
        <span className="flex min-w-0 items-center justify-between gap-2">
          <span id={nameId} className="truncate font-semibold text-label">
            {printer.name}
          </span>
          {mode !== null && !outOfService && (
            <span title={mode} className="inline-flex shrink-0 items-center text-muted">
              <ModeIcon size={16} aria-hidden="true" />
              <span className="sr-only">{mode}</span>
            </span>
          )}
        </span>
        <span className="flex min-w-0 text-label">{state}</span>
        {extras && (
          <span data-extras="" className="flex min-w-0 items-center gap-3">
            {(noFilament || stuck) && (
              <span className="inline-flex min-w-0 shrink-0 items-center gap-1 font-medium text-body text-check">
                <WarningAlt size={16} aria-hidden="true" className="shrink-0" />
                {/* Its own message: the tile's words must fit the narrow edge cells of a table. */}
                <span className="truncate">
                  {noFilament
                    ? t({ context: 'printer tile', message: 'No filament' })
                    : t({ context: 'printer tile', message: 'Filament stuck' })}
                </span>
              </span>
            )}
            {warnings !== null && <WarningMark summary={warnings} />}
          </span>
        )}
      </span>
      <span id={stateId} className="sr-only">
        {describedWith(stateText, warnings)}
      </span>
    </Link>
  );
}
