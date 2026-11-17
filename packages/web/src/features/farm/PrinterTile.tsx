import { CircleDash, Time, Upload, WarningAlt } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { useContext, useId } from 'react';
import type { PrinterView } from '../../app/api.ts';
import { imageUrl } from '../../app/models.ts';
import { ProgressBar } from '../../ui/ProgressBar.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { useReceiving } from '../files/distribution.ts';
import { PrinterTimeSource } from '../printing/PrintTimeSource.tsx';
import { useLoadShort } from '../printing/runText.ts';
import { useOpenRuns, useRunStep } from '../printing/useOpenRuns.ts';
import { useWaitShort } from '../scheduler/decisionText.tsx';
import { decisionOf, useSchedulerDecisions } from '../scheduler/queries.ts';
import { useScheduledStep } from '../scheduler/scheduledStart.ts';
import {
  overrunS,
  pausedFilamentStuck,
  pausedWithoutFilament,
  printProgress,
} from './attention.ts';
import { ListSearchContext } from './farmOrder.ts';
import { jobThumbnailUrl } from './jobThumbnail.ts';
import { ModeMark } from './ModeMark.tsx';
import { SpoolRunoutMark } from './spoolRunout.tsx';
import { OUT_OF_SERVICE_TILE, useOutOfServiceLook, usePrinterLook } from './states.tsx';
import { useTimeText } from './time.ts';
import { describedWith, useWarningSummary, WarningMark } from './WarningMark.tsx';

/** "62%" of a file on its way here from a distribution; null for none. The state stays as it is. */
export function receivingPercent(
  receiving: { sentBytes: number; totalBytes: number } | undefined,
): string | null {
  if (receiving === undefined) return null;
  const { sentBytes, totalBytes } = receiving;
  return `${totalBytes === 0 ? 0 : Math.round((sentBytes / totalBytes) * 100)}%`;
}

/** The height of a tile, 96 px; an empty cell beside one keeps it too. */
export const TILE_HEIGHT = 'h-24';

export interface PrinterTileProps {
  printer: PrinterView;
  now: Date;
}

/**
 * What adds a third line to a tile: a reason for a pause, the plate a start or a print makes, or
 * warnings.
 */
function useTileExtras(printer: PrinterView) {
  const warnings = useWarningSummary()(printer);
  const reasonable = printer.mode !== 'out_of_service' && printer.needsCheck === null;
  const run = useOpenRuns().get(printer.id);
  const change = run?.pauseChange ?? null;
  const atChange = reasonable && change !== null;
  const noFilament = reasonable && change === null && pausedWithoutFilament(printer);
  const stuck = reasonable && change === null && pausedFilamentStuck(printer);
  // A reason to act outranks the name of what prints. A print without a plate has only its file,
  // which is too technical for a tile (owner, 2026-11-10).
  const plate =
    reasonable && !atChange && !noFilament && !stuck ? (run?.plate?.name ?? null) : null;
  // When the spool may run out, beside the print it runs out in (main design 4.5.14).
  const runout =
    reasonable && printer.state === 'printing' && (printer.spoolRunout ?? null) !== null;
  const extras = atChange || noFilament || stuck || plate !== null || runout || warnings !== null;
  return { warnings, noFilament, stuck, change: atChange ? change : null, plate, runout, extras };
}

/**
 * The height and padding of a tile: less padding with a third line, which fits the same height. Only
 * warnings make a tile taller, because their words are never cut.
 */
export function useTileBox(printer: PrinterView): string {
  const { extras, warnings } = useTileExtras(printer);
  if (warnings !== null) return 'min-h-24 items-stretch px-4 py-3';
  return `${TILE_HEIGHT} items-center ${extras ? 'px-4 py-3' : 'p-4'}`;
}

export interface TileBodyProps extends PrinterTileProps {
  /**
   * False where the name stands above already: the state, its word included, takes the name's line.
   */
  named?: boolean;
  /** Ids for the tile's link to name and describe itself with. */
  nameId?: string | undefined;
  stateId?: string | undefined;
}

/**
 * What a tile shows, inside its link: two lines of a fixed height, so a rack reads as a grid at a
 * glance. The first line is the name, the second the state, or the progress and end time of a print;
 * the photo, when the printer has one, sits beside them at 56 px. Words are in label size, numbers in
 * body size, to be read from a step back. A pause gets a third line with its reason when there is
 * one to tell (no filament), in the same height with less padding; warnings get one too, and their
 * words may make the tile taller. A printer out of service shows only that, in red, on a shaded tile.
 */
export function TileBody({ printer, now, named = true, nameId, stateId }: TileBodyProps) {
  const { t } = useLingui();
  const time = useTimeText();
  // A start under way says its step; a start the scheduler reserved says when it begins.
  const runStep = useRunStep()(printer);
  const scheduledStep = useScheduledStep()(printer, now);
  const step = runStep ?? scheduledStep;
  const printerLook = usePrinterLook()(printer, now);
  const loadShort = useLoadShort();
  const broken = useOutOfServiceLook();
  const { warnings, noFilament, stuck, change, plate, runout, extras } = useTileExtras(printer);
  // What to load is too long for the state's line, so it takes the third.
  const look =
    change === null
      ? (step ?? printerLook)
      : { label: t`Load filament`, icon: WarningAlt, tone: 'text-check' as const };
  const progress = printProgress(printer);
  // What is on the bed while a plate is there, the printer's photo otherwise.
  const picture =
    jobThumbnailUrl(printer) ?? (printer.photo === null ? null : imageUrl(printer.photo.id));
  const over = overrunS(printer, now);
  const outOfService = printer.mode === 'out_of_service';
  const printingLine = !outOfService && printer.state === 'printing' && printer.needsCheck === null;
  const percent = progress === null ? null : `${Math.round(progress * 100)}%`;
  const getting = receivingPercent(useReceiving()[printer.id]);
  const waitShort = useWaitShort();
  // Why the scheduler leaves a free printer standing, in place of "Idle"; only where it would start
  // the printer by itself otherwise.
  const decision = decisionOf(useSchedulerDecisions().data, printer.id);
  const wait =
    printer.state === 'idle' &&
    step === null &&
    decision?.mode === 'on' &&
    !decision.likely &&
    decision.wait != null
      ? decision.wait
      : null;

  let state = <StatusMark icon={look.icon} tone={look.tone} label={look.label} />;
  let stateText = change === null ? look.label : (step?.label ?? look.label);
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
        <span className="inline-flex items-center gap-1 text-text">
          {time.clock(new Date(printer.endsAt), now)}
          <PrinterTimeSource printer={printer} interactive={false} />
        </span>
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
  } else if (runStep === null && scheduledStep?.at != null) {
    // The whole label does not fit a tile; the pre-heat time stays whole at the end, as a print's
    // end time does.
    stateText = scheduledStep.label;
    state = (
      <span className="flex w-full min-w-0 items-center justify-between gap-2">
        <StatusMark
          icon={scheduledStep.icon}
          tone={scheduledStep.tone}
          label={scheduledStep.word}
        />
        <span className="mono shrink-0 text-body text-muted">{scheduledStep.at}</span>
      </span>
    );
  } else if (wait !== null) {
    const reason = waitShort(wait);
    stateText = t`Waits: ${reason}`;
    state = <StatusMark icon={CircleDash} tone="text-muted" label={stateText} />;
  } else if (noFilament || stuck) {
    stateText = noFilament ? t`Paused, no filament` : t`Paused, filament stuck`;
    state = (
      <span className="flex w-full min-w-0 items-center justify-between gap-2">
        <StatusMark icon={look.icon} tone={look.tone} label={look.label} />
        {percent !== null && <span className="mono shrink-0 text-body text-muted">{percent}</span>}
      </span>
    );
  }

  const printingWord = <StatusMark icon={look.icon} tone={look.tone} label={look.label} />;
  // Without the name a print still says what it does; any other state moves up as it is.
  const first = named ? (
    <span id={nameId} className="truncate font-semibold text-label">
      {printer.name}
    </span>
  ) : (
    <span className="flex min-w-0 flex-1 text-label">{printingLine ? printingWord : state}</span>
  );
  const twoLines = named || printingLine;

  return (
    <>
      {picture !== null && (
        <img
          src={picture}
          alt=""
          loading="lazy"
          className="size-14 shrink-0 self-center rounded-control bg-ground object-contain"
        />
      )}
      <span
        className={`flex h-full min-w-0 flex-1 flex-col ${twoLines || extras ? 'justify-between' : 'justify-center'}`}
      >
        <span className="flex min-w-0 items-center justify-between gap-2">
          {first}
          {getting !== null && (
            <span className="inline-flex shrink-0 items-center gap-1 text-meta text-muted">
              <Upload size={14} aria-hidden="true" />
              {t`Getting a file`}
              <span className="mono">{getting}</span>
            </span>
          )}
          <ModeMark printer={printer} />
        </span>
        {twoLines && <span className="flex min-w-0 text-label">{state}</span>}
        {extras && (
          // Warnings wrap in a line of their own when they do not fit beside the rest, so a
          // runout or a reason never squeezes them to nothing; without warnings the line stays one.
          <span
            data-extras=""
            className={`flex min-w-0 items-center ${warnings === null ? 'gap-3' : 'flex-wrap gap-x-3 gap-y-1'}`}
          >
            {(change !== null || plate !== null || runout || noFilament || stuck) && (
              <span className="flex min-w-0 max-w-full items-center gap-3">
                {change !== null && (
                  <span className="truncate font-medium text-body text-check">
                    {loadShort(change)}
                  </span>
                )}
                {plate !== null && (
                  <span className="min-w-0 truncate font-medium text-body">{plate}</span>
                )}
                {runout && <SpoolRunoutMark printer={printer} now={now} />}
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
              </span>
            )}
            {warnings !== null && <WarningMark summary={warnings} />}
          </span>
        )}
      </span>
      {stateId !== undefined && (
        <span id={stateId} className="sr-only">
          {describedWith(stateText, warnings)}
        </span>
      )}
    </>
  );
}

/** One printer in its cell: the whole tile is the link to the printer page. */
export function PrinterTile({ printer, now }: PrinterTileProps) {
  const search = useContext(ListSearchContext);
  const nameId = useId();
  const stateId = useId();
  const box = useTileBox(printer);
  const outOfService = printer.mode === 'out_of_service';
  return (
    <Link
      to="/printers/$printerId"
      params={{ printerId: printer.id }}
      search={search}
      aria-labelledby={nameId}
      aria-describedby={stateId}
      data-out-of-service={outOfService}
      className={`surface flex min-w-0 gap-3 ${box} no-underline outline-brass-hi hover:bg-surface-hover ${outOfService ? `${OUT_OF_SERVICE_TILE} text-muted` : 'text-text'}`}
    >
      <TileBody printer={printer} now={now} nameId={nameId} stateId={stateId} />
    </Link>
  );
}
