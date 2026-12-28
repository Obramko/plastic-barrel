import { ChevronDown, ChevronRight } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { ApiError, useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { printersQuery } from '../../app/printers.ts';
import { Button } from '../../ui/Button.tsx';
import { Select } from '../../ui/Select.tsx';
import { useQueueName } from '../queues/queueText.ts';
import type { DecisionLogSearch } from './decisionLogSearch.ts';
import { useConfirmationShort, useNothingWhy, usePlateName, useStartWhy } from './decisionText.tsx';
import { PassedOverLine } from './PassedOverLine.tsx';
import { type DecisionLogEntry, SCHEDULER_DECISIONS_KEY, useSchedulerName } from './queries.ts';

const PAGE = 100;
const ALL = 'all';

/** Why the server's check dropped a start, in words; the code itself for one it does not know. */
function useDroppedText(): (code: string | null) => string {
  const { t } = useLingui();
  return (code) => {
    switch (code) {
      case 'row_gone':
        return t`the row was removed`;
      case 'row_closed':
        return t`the order is not active`;
      case 'row_done':
        return t`the row needs nothing more`;
      case 'row_mismatch':
        return t`the row no longer prints this plate`;
      case 'version_gone':
        return t`the plate changed`;
      case 'not_auto':
        return t`the printer left auto`;
      case 'not_ready':
      case 'not_cleared':
      case 'needs_check':
        return t`the printer was not ready`;
      case 'start_in_progress':
        return t`another start was under way`;
      case 'restart_waiting':
        return t`a restart waited for the printer`;
      case 'filament_change_open':
        return t`the filament of the printer was being changed`;
      case 'no_filament':
        return t`the printer had no filament`;
      case 'other_material':
        return t`the printer held another material`;
      case 'print_blocked':
        return t`a print block`;
      default:
        return code ?? '';
    }
  };
}

function Outcome({ entry }: { entry: DecisionLogEntry }) {
  const { t } = useLingui();
  const dropped = useDroppedText();
  let label: string;
  let tone: string;
  switch (entry.outcome) {
    case 'started':
      // The plate waits for a bed measurement the farm runs first; it starts at a later decision.
      // Or for the pass under way of a file that repeats its plate, after which the farm ends it.
      label =
        entry.outcomeReason === 'bed_measurement_first'
          ? t`Bed measurement first`
          : entry.outcomeReason === 'repeats_end_first'
            ? t`Repeated print ends first`
            : t({ context: 'decision log', message: 'Started' });
      tone = 'border-busy text-busy';
      break;
    case 'waiting':
      label = t`Waits for a person`;
      tone = 'border-check text-check';
      break;
    case 'dropped': {
      const why = dropped(entry.outcomeReason);
      label = t`Dropped: ${why}`;
      tone = 'border-check text-check';
      break;
    }
    default:
      label = t({ context: 'decision log', message: 'Nothing started' });
      tone = 'border-rule text-muted';
  }
  return (
    <span
      className={`inline-flex shrink-0 items-center self-start rounded-full desk:self-auto border px-2 text-meta ${tone}`}
    >
      {label}
    </span>
  );
}

function Entry({ entry }: { entry: DecisionLogEntry }) {
  const { t } = useLingui();
  const dates = useDates();
  const plateName = usePlateName();
  const queueName = useQueueName();
  const startWhy = useStartWhy();
  const nothingWhy = useNothingWhy();
  const confirmShort = useConfirmationShort();
  const [open, setOpen] = useState(false);
  const at = new Date(entry.at);
  const decision = entry.decision;
  const start = decision?.start ?? null;
  const waitsFor = entry.outcome === 'waiting' && start !== null ? confirmShort(start) : '';
  const outside = entry.scheduler !== 'player';
  const schedulerName = useSchedulerName()(entry.scheduler);
  let text = entry.sentence;
  // An outside scheduler's sentence is shown as it came (rethink spec 11.6f); the player's is
  // built from its reasons in the reader's language.
  if (decision != null && !outside) {
    text =
      start === null
        ? nothingWhy(decision)
        : t`Took ${plateName(start.plateName)} from ${queueName(start.queue)}: it ${startWhy(start, at)}.`;
  }
  const lost: Record<string, string> = {
    misses_visit: t`misses the planned visit`,
    farther_from_visit: t`ends farther from a visit`,
    not_in_common_end: t`not in the common end`,
    later_in_order: t`later in the row order`,
    shorter: t`shorter`,
    ends_without_people: t`ends without people`,
    not_for_date: t`not needed for the nearest date`,
    more_kits_made: t`its part has more kits made`,
  };
  const passed = decision?.passedOver ?? [];
  const details = [
    ...(start?.others ?? []).map((other) => {
      const plate = plateName(other.plateName);
      const why = lost[other.why] ?? other.why;
      return t`Lost: ${plate}, ${why}`;
    }),
  ];
  return (
    <li className="flex flex-col gap-1.5 border-rule border-t py-3">
      <div className="flex flex-col gap-1 desk:flex-row desk:items-baseline desk:gap-3">
        <span className="flex shrink-0 items-baseline gap-3 desk:w-40">
          <span className="mono w-12 shrink-0 text-muted">{dates.time(at)}</span>
          <span className="truncate font-semibold">{entry.printerName}</span>
        </span>
        <span className="min-w-0 flex-1">
          {text}
          {outside && <span className="text-muted"> · {schedulerName}</span>}
          {waitsFor !== '' && (
            <span className="block text-muted">{t`A person confirms the start: ${waitsFor}`}</span>
          )}
        </span>
        <Outcome entry={entry} />
      </div>
      {details.length + passed.length > 0 && (
        <div className="desk:pl-[10.75rem]">
          <Button
            variant="quiet"
            className="-mx-4"
            aria-expanded={open}
            onPress={() => setOpen(!open)}
          >
            {open ? (
              <ChevronDown size={16} aria-hidden="true" />
            ) : (
              <ChevronRight size={16} aria-hidden="true" />
            )}
            {t({ context: 'decision log', message: 'Why' })}
          </Button>
          {open && (
            <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-meta text-muted">
              {passed.map((one) => (
                <PassedOverLine key={one.queue.id} passed={one} />
              ))}
              {details.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * The scheduler's decision log (rethink spec 12.2, owner 24 November): every start, every start
 * that waits or was dropped, and every change of why a printer stood idle, newest first, by day,
 * for 30 days. A printer filter narrows it; "Why" folds out the queues passed over and the plates
 * that lost.
 */
export function DecisionLogPage({ search }: { search: DecisionLogSearch }) {
  const { t } = useLingui();
  const api = useApi();
  const dates = useDates();
  const navigate = useNavigate();
  const printers = useQuery(printersQuery(api)).data ?? [];
  const printerId = search.printer;
  const log = useInfiniteQuery({
    queryKey: [...SCHEDULER_DECISIONS_KEY, 'log-page', printerId ?? ALL] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      const { data, response } = await api.GET('/api/scheduler/decision-log', {
        params: {
          query: {
            limit: PAGE,
            ...(printerId === undefined ? {} : { printerId }),
            ...(pageParam === undefined ? {} : { before: pageParam }),
          },
        },
      });
      if (data === undefined)
        throw new ApiError('GET /api/scheduler/decision-log', response.status);
      return data.entries;
    },
    getNextPageParam: (last) => (last.length < PAGE ? undefined : last.at(-1)?.at),
  });
  const entries = log.data?.pages.flat() ?? [];
  const days: Array<{ key: string; at: Date; entries: DecisionLogEntry[] }> = [];
  for (const entry of entries) {
    const at = new Date(entry.at);
    const key = dates.day(at);
    const last = days.at(-1);
    if (last?.key === key) last.entries.push(entry);
    else days.push({ key, at, entries: [entry] });
  }
  return (
    <>
      <PageHeader
        title={t`Decision log`}
        summary={
          <span>{t`Every start of the scheduler, a start that waits or was dropped, and why a printer stood idle. 30 days.`}</span>
        }
      />
      <Select
        label={t`Printer`}
        className="w-full desk:w-64"
        value={printerId ?? ALL}
        onChange={(value) =>
          void navigate({
            to: '/decision-log',
            search: value === ALL ? {} : { printer: value },
          })
        }
        options={[
          { id: ALL, label: t`All printers` },
          ...[...printers]
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((printer) => ({ id: printer.id, label: printer.name })),
        ]}
      />
      {log.isPending ? (
        <p role="status" className="m-0 text-muted">
          <Trans>Loading the decisions…</Trans>
        </p>
      ) : log.isError ? (
        <p role="alert" className="m-0 text-muted">
          <Trans>Could not load the decisions.</Trans>
        </p>
      ) : entries.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>The scheduler has decided nothing in the last 30 days.</Trans>
        </p>
      ) : (
        days.map((day) => (
          <section key={day.key} className="flex flex-col">
            <h2 className="m-0 mb-1 font-semibold text-label">
              {dates.format(day.at, { weekday: 'short', day: 'numeric', month: 'short' })}
            </h2>
            <ul className="m-0 list-none p-0">
              {day.entries.map((entry) => (
                <Entry key={entry.id} entry={entry} />
              ))}
            </ul>
          </section>
        ))
      )}
      {log.hasNextPage && (
        <Button className="self-start" onPress={() => void log.fetchNextPage()}>
          <Trans>Older decisions</Trans>
        </Button>
      )}
    </>
  );
}
