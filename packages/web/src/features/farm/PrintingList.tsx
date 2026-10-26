import { Trans, useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { useId } from 'react';
import type { PrinterView } from '../../app/api.ts';
import { LastKnown } from '../../app/LastKnown.tsx';
import { ProgressBar } from './PrinterTile.tsx';
import { secondsUntil, useTimeText } from './time.ts';

function endOf(printer: PrinterView): number {
  return printer.endsAt === null ? Number.POSITIVE_INFINITY : Date.parse(printer.endsAt);
}

/** Running prints, soonest end first: the phone's short answer to "what is printing?". */
export function PrintingList({ printers, now }: { printers: PrinterView[]; now: Date }) {
  const { t } = useLingui();
  const time = useTimeText();
  const titleId = useId();
  const running = printers
    .filter((printer) => printer.state === 'printing' || printer.state === 'heating')
    .sort((a, b) => endOf(a) - endOf(b) || a.name.localeCompare(b.name));
  if (running.length === 0) return null;
  return (
    <LastKnown className="desk:hidden">
      <section aria-labelledby={titleId} className="flex flex-col gap-1">
        <h2 id={titleId} className="m-0 mt-1.5 px-0.5 font-semibold text-[16px]">
          <Trans>Printing now</Trans>{' '}
          <span className="mono font-normal text-muted">{running.length}</span>
        </h2>
        <ul className="m-0 list-none p-0">
          {running.map((printer) => (
            <li key={printer.id} className="border-line border-t">
              <Link
                to="/printers/$printerId"
                params={{ printerId: printer.id }}
                className="flex min-h-11 flex-col justify-center gap-1.5 px-0.5 py-2.5 text-text no-underline"
              >
                <span className="flex justify-between gap-2">
                  <span className="font-medium">{printer.name}</span>
                  <span className="mono inline-flex gap-2 text-cap">
                    {printer.state === 'heating' ? (
                      <span className="text-muted">
                        <Trans>heating</Trans>
                      </span>
                    ) : printer.endsAt === null ? (
                      <span className="text-muted">
                        <Trans>No end time yet</Trans>
                      </span>
                    ) : (
                      <>
                        <span className="font-medium">
                          {time.clock(new Date(printer.endsAt), now)}
                        </span>
                        <span className="text-muted">
                          {time.left(secondsUntil(new Date(printer.endsAt), now))}
                        </span>
                      </>
                    )}
                  </span>
                </span>
                {printer.snapshot.job.progress !== null && (
                  <ProgressBar progress={printer.snapshot.job.progress} label={t`Progress`} />
                )}
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </LastKnown>
  );
}
