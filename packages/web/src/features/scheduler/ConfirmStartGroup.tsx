import { ChevronRight, Play } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import type { Place, PrinterView } from '../../app/api.ts';
import { Button } from '../../ui/Button.tsx';
import { placeText } from '../farm/position.ts';
import { useConfirmationShort, usePlateName } from './decisionText.tsx';
import { decisionOf, type StartDecision, useSchedulerDecisions } from './queries.ts';
import { StartConfirmation } from './StartConfirmation.tsx';

/** A printer whose reserved start waits for a person to confirm it. */
export interface AwaitingStart {
  printer: PrinterView;
  start: StartDecision;
}

/**
 * The printers whose start the scheduler holds for a person: decided in the mode `on`, not a likely
 * decision, and not confirmed yet.
 */
export function useAwaitingStarts(printers: PrinterView[]): AwaitingStart[] {
  const answer = useSchedulerDecisions().data;
  return printers.flatMap((printer) => {
    const decision = decisionOf(answer, printer.id);
    const start = decision?.start;
    if (decision === undefined || start == null) return [];
    const awaits =
      decision.mode === 'on' &&
      !decision.likely &&
      start.awaitsConfirmation &&
      start.confirmation === null;
    return awaits ? [{ printer, start }] : [];
  });
}

/** One row of "Confirm start": the printer, the plate, why it waits, and the button. */
export function ConfirmStartRow({
  item,
  places,
  canOperate,
}: {
  item: AwaitingStart;
  places: Place[];
  canOperate: boolean;
}) {
  const { t } = useLingui();
  const plateName = usePlateName();
  const reasons = useConfirmationShort()(item.start);
  const [open, setOpen] = useState(false);
  const { printer, start } = item;
  const name = printer.name;
  // Named as in the dialog's title, so the button and the dialog share one message.
  const printerName = name;
  const where = placeText(printer.place, places);

  return (
    <li className="flex flex-col gap-3 border-rule border-t py-3 desk:min-h-14 desk:flex-row desk:items-center desk:gap-4 desk:py-1.5">
      <div className="flex min-w-0 flex-1 flex-col gap-1 desk:flex-row desk:items-center desk:gap-4">
        <div className="flex min-w-0 items-baseline gap-2 desk:w-48 desk:shrink-0">
          <Link
            to="/printers/$printerId"
            params={{ printerId: printer.id }}
            className="truncate font-semibold text-label text-text no-underline hover:underline"
          >
            {name}
          </Link>
          {where !== null && <span className="truncate text-meta text-muted">{where}</span>}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 desk:flex-1">
          <span>{plateName(start.plate.plateName)}</span>
          {reasons !== '' && <span className="text-muted">· {reasons}</span>}
        </div>
      </div>
      {canOperate ? (
        <Button
          variant="brass"
          onPress={() => setOpen(true)}
          aria-label={t`Confirm the start on ${printerName}`}
          className="w-full desk:w-auto"
        >
          <Play size={16} aria-hidden="true" />
          {t`Confirm start`}
        </Button>
      ) : (
        <Link
          to="/printers/$printerId"
          params={{ printerId: printer.id }}
          aria-label={t`Open ${name}`}
          className="-ml-3 inline-flex min-h-11 items-center gap-1 self-start rounded-control px-3 font-medium text-muted no-underline outline-brass-hi hover:text-text desk:ml-0 desk:self-auto"
        >
          <Trans>Open</Trans>
          <ChevronRight size={16} aria-hidden="true" />
        </Link>
      )}
      {open && (
        <StartConfirmation
          printerId={printer.id}
          printerName={name}
          start={start}
          onClose={() => setOpen(false)}
        />
      )}
    </li>
  );
}
