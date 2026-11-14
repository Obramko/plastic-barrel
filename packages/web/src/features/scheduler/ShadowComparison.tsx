import {
  type CarbonIconType,
  CheckmarkOutline,
  ChevronDown,
  CircleDash,
  Misuse,
  WarningAlt,
} from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { Button, Disclosure, DisclosurePanel, Heading } from 'react-aria-components';
import { useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { usePlateName, useWaitShort } from './decisionText.tsx';
import { type ShadowRow, shadowComparisonQuery, useSchedulerDecisions } from './queries.ts';

const CELL = 'py-2 align-top desk:px-3 desk:first:pl-0 desk:last:pr-0';

/** How a match looks: the state's icon, colour and word. */
function useMatchLook(): (match: ShadowRow['match']) => {
  icon: CarbonIconType;
  tone: string;
  label: string;
} {
  const { t } = useLingui();
  return (match) => {
    switch (match) {
      case 'same':
        return { icon: CheckmarkOutline, tone: 'text-done', label: t`Same plate` };
      case 'other':
        return { icon: WarningAlt, tone: 'text-check', label: t`Another plate` };
      case 'would_wait':
        return { icon: WarningAlt, tone: 'text-check', label: t`Would have waited` };
      default:
        return { icon: Misuse, tone: 'text-muted', label: t`Nothing started` };
    }
  };
}

function Row({ row }: { row: ShadowRow }) {
  const { t } = useLingui();
  const dates = useDates();
  const plateName = usePlateName();
  const waitShort = useWaitShort();
  const look = useMatchLook()(row.match);
  const time = (at: string) => dates.time(new Date(at));
  const decided = new Date(row.decidedAt);
  const { scheduler, started } = row;
  const who =
    started === null
      ? ''
      : (started.startedBy?.username ??
        (started.source === 'printer'
          ? t`from the printer`
          : started.source === 'manager'
            ? t`from the manager`
            : t`started elsewhere`));
  return (
    <tr className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 border-rule border-t py-2 desk:table-row desk:py-0">
      <td className={`${CELL} mono text-muted desk:text-text`}>
        {dates.format(decided, { day: 'numeric', month: 'short' })} {dates.time(decided)}
      </td>
      <td className={`${CELL} col-span-2 row-start-2`}>
        <span className="text-muted desk:hidden">{t`Scheduler:`} </span>
        {scheduler.kind === 'wait' ? (
          <span className="inline-flex flex-wrap items-baseline gap-x-1.5">
            <StatusMark icon={CircleDash} tone="text-muted" label={t`waits:`} truncate={false} />
            <span className="text-muted">
              {waitShort({ reason: scheduler.reason, text: null, stretch: null })}
            </span>
          </span>
        ) : (
          <>
            {plateName(scheduler.plateName)}
            {scheduler.heatAt !== null && (
              <span className="text-muted">
                {', '}
                {t`pre-heat`} <span className="mono">{time(scheduler.heatAt)}</span>
              </span>
            )}
          </>
        )}
      </td>
      <td className={`${CELL} col-span-2 row-start-3`}>
        <span className="text-muted desk:hidden">{t`People:`} </span>
        {started === null ? (
          <span className="text-muted">{t`nothing started before the next clear`}</span>
        ) : (
          <>
            {started.plateId === null
              ? t`A file outside the catalog`
              : plateName(started.plateName)}
            <span className="text-muted">
              {', '}
              <span className="mono">{time(started.at)}</span>, {who}
            </span>
          </>
        )}
      </td>
      <td className={`${CELL} col-start-2 row-start-1 text-right desk:text-left`}>
        <StatusMark icon={look.icon} tone={look.tone} label={look.label} truncate={false} />
      </td>
    </tr>
  );
}

/**
 * On a printer's History tab while the scheduler runs in shadow mode (M3 plan Task 7.7): what the
 * scheduler would have started after each clear, next to what people started. Closed by default;
 * its heading row says how often the plate was the same.
 */
export function ShadowComparison({ printerId }: { printerId: string }) {
  const { t } = useLingui();
  const api = useApi();
  const shadow = useSchedulerDecisions().data?.mode === 'shadow';
  const rows = useQuery({ ...shadowComparisonQuery(api, printerId), enabled: shadow });
  if (!shadow) return null;
  const list = rows.data;
  const same = list?.filter((row) => row.match === 'same').length ?? 0;
  const total = list?.length ?? 0;
  return (
    <Disclosure className="group flex min-w-0 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <Heading className="m-0">
          <Button
            slot="trigger"
            className="-ml-1 flex min-h-11 cursor-pointer items-center gap-2 rounded-control text-left border-0 bg-transparent px-1 font-semibold text-heading text-text outline-brass-hi focus-visible:outline-2"
          >
            <ChevronDown
              size={20}
              aria-hidden="true"
              className="-rotate-90 text-muted group-data-[expanded]:rotate-0"
            />
            {t`Scheduler in shadow mode`}
          </Button>
        </Heading>
        {total > 0 && <span className="text-muted">{t`Same plate in ${same} of ${total}`}</span>}
      </div>
      <DisclosurePanel>
        <div className="flex flex-col gap-4 pt-2">
          <p className="m-0 max-w-prose text-muted">
            {t`What the scheduler would have started after each clear, next to what people started. Nothing here reached the printer.`}
          </p>
          {list === undefined ? (
            <p role={rows.isError ? 'alert' : 'status'} className="m-0 text-muted">
              {rows.isError
                ? t`Could not load the scheduler’s decisions.`
                : t`Loading the scheduler’s decisions…`}
            </p>
          ) : list.length === 0 ? (
            <p className="m-0 text-muted">
              {t`No decisions to compare yet. A row appears once someone starts a print after the scheduler decided, or the scheduler would have started one and nobody did.`}
            </p>
          ) : (
            <table className="w-full border-collapse text-left">
              <thead className="hidden desk:table-header-group">
                <tr className="text-meta text-muted">
                  <th className={`${CELL} font-medium`}>{t`Decision`}</th>
                  <th className={`${CELL} font-medium`}>{t`Scheduler would start`}</th>
                  <th className={`${CELL} font-medium`}>{t`People started`}</th>
                  <th className={`${CELL} font-medium`}>{t`Comparison`}</th>
                </tr>
              </thead>
              <tbody>
                {list.map((row) => (
                  <Row key={row.decidedAt} row={row} />
                ))}
              </tbody>
            </table>
          )}
        </div>
      </DisclosurePanel>
    </Disclosure>
  );
}
