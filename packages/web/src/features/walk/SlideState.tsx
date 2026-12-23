import { ArrowRight, WarningAlt } from '@carbon/icons-react';
import { Trans } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import type { PrinterView } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { LastKnown } from '../../app/LastKnown.tsx';
import type { PrinterListSearch } from '../farm/farmOrder.ts';
import { TileBody, useTileBox } from '../farm/PrinterTile.tsx';
import { OUT_OF_SERVICE_TILE, useCheckReason } from '../farm/states.tsx';
import { BedPicture } from '../printer/BedPicture.tsx';
import { EmergencyStop } from '../printer/EmergencyStop.tsx';
import { KlipperRestart } from '../printer/KlipperRestart.tsx';
import { PrinterSays } from '../printer/PrinterSays.tsx';
import { startUnderWay, useOpenRuns } from '../printing/useOpenRuns.ts';
import { SlideActions } from './SlideActions.tsx';
import { SlidePrint } from './SlidePrint.tsx';

/**
 * The state of the printer on screen: the dashboard's tile without the name, which the screen's
 * head already says, then the file, the reason for a check and what a person can do about it.
 */
export function SlideState({
  printer,
  search,
  onAsking,
}: {
  printer: PrinterView;
  search: PrinterListSearch;
  onAsking?: ((asking: boolean) => void) | undefined;
}) {
  const now = useNow();
  const checkReason = useCheckReason();
  const box = useTileBox(printer);
  // A start under way prints its own file; until it runs, Klipper still reports the one before.
  const run = useOpenRuns().get(printer.id);
  const filename = startUnderWay(run) ? run.path : printer.snapshot.job.filename;
  const outOfService = printer.mode === 'out_of_service';
  return (
    <LastKnown innerClassName="flex flex-col gap-4">
      <div
        className={`surface flex min-w-0 gap-3 ${box} ${outOfService ? `${OUT_OF_SERVICE_TILE} text-muted` : 'text-text'}`}
      >
        <TileBody printer={printer} now={now} named={false} />
      </div>
      {/* New for each printer, so a question does not follow the walk. */}
      <EmergencyStop key={`stop-${printer.id}`} printer={printer} size="lg" onAsking={onAsking} />
      {/* New for each printer, so a question does not follow the walk. */}
      <KlipperRestart
        key={`restart-${printer.id}`}
        printer={printer}
        size="lg"
        onAsking={onAsking}
      />
      <PrinterSays printer={printer} />
      {filename !== null && (
        <dl className="m-0 flex flex-col gap-0.5">
          <dt className="text-meta text-muted">
            <Trans>File</Trans>
          </dt>
          <dd className="mono m-0 break-all">{filename}</dd>
        </dl>
      )}
      {printer.needsCheck !== null && (
        <p className="m-0 inline-flex items-center gap-1.5 font-medium text-check">
          <WarningAlt size={16} aria-hidden="true" className="shrink-0" />
          {checkReason(printer.needsCheck.reason)}
        </p>
      )}
      {/* New for each printer, so a picture does not follow the walk. */}
      <BedPicture key={`bed-${printer.id}`} printer={printer} />
      {/* New for each printer, so a start does not follow the walk. */}
      <SlidePrint key={`print-${printer.id}`} printer={printer} onAsking={onAsking} />
      {/* New for each printer, so a failed action does not follow the walk. */}
      <SlideActions key={`actions-${printer.id}`} printer={printer} onAsking={onAsking} />
      <Link
        to="/printers/$printerId"
        params={{ printerId: printer.id }}
        search={search}
        className="inline-flex min-h-11 items-center gap-1.5 self-start font-medium text-text underline decoration-control-edge underline-offset-4 hover:decoration-text"
      >
        <Trans>Open printer</Trans>
        <ArrowRight size={16} aria-hidden="true" />
      </Link>
    </LastKnown>
  );
}
