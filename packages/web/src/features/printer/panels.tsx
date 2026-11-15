import {
  type CarbonIconType,
  Checkmark,
  CheckmarkOutline,
  CircleDash,
  InProgress,
  MisuseOutline,
  PauseOutline,
  StopOutline,
  TemperatureHot,
  Time,
  WarningAlt,
} from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { endSentence } from '@plastic-barrel/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useId, useState } from 'react';
import { type PrinterView, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { mergePrinter } from '../../app/events.ts';
import { useHold, useHoldSummary } from '../../app/hold.ts';
import { PRINTERS_KEY, VISIT_KEY } from '../../app/printers.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { HeatedBedIcon, NozzleIcon } from '../../ui/heaterIcons.tsx';
import { ProgressBar } from '../../ui/ProgressBar.tsx';
import { Section } from '../../ui/Section.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { overrunS, printProgress } from '../farm/attention.ts';
import { jobThumbnailUrl } from '../farm/jobThumbnail.ts';
import { SpoolRunoutMark } from '../farm/spoolRunout.tsx';
import { useCheckReason } from '../farm/states.tsx';
import { secondsUntil, useTimeText } from '../farm/time.ts';
import { useNotificationText } from '../notifications/kinds.tsx';
import { recentNotificationsQuery } from '../notifications/notifications.ts';
import { ClearButton } from '../printing/ClearButton.tsx';
import { PlateTitle } from '../printing/PlateTitle.tsx';
import { PrinterTimeSource } from '../printing/PrintTimeSource.tsx';
import { printerRunsQuery } from '../printing/queries.ts';
import { runTarget } from '../printing/RunLink.tsx';
import { runTitle, startUnderWay, useOpenRuns } from '../printing/useOpenRuns.ts';
import { useHeaterName } from './heaterName.ts';

/** A titled part of the printer page; the title names the region for assistive technology. */
export function Panel({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Section title={title} aside={aside}>
      {children}
    </Section>
  );
}

export interface NeedsCheckPanelProps {
  printer: PrinterView;
  canOperate: boolean;
}

/** The latch (spec 4.1.3): why the printer waits for a person, and the button that releases it. */
export function NeedsCheckPanel({ printer, canOperate }: NeedsCheckPanelProps) {
  const api = useApi();
  const queryClient = useQueryClient();
  const checkReason = useCheckReason();
  const titleId = useId();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  if (printer.needsCheck === null) return null;
  const reason = checkReason(printer.needsCheck.reason);

  async function confirm() {
    setPending(true);
    setFailed(false);
    try {
      const { data } = await api.POST('/api/printers/needs-check/clear', {
        body: { ids: [printer.id] },
      });
      if (data === undefined) {
        setFailed(true);
        return;
      }
      queryClient.setQueryData<PrinterView[]>(PRINTERS_KEY, (list) =>
        data.reduce<PrinterView[] | undefined>((acc, view) => mergePrinter(acc, view), list),
      );
      void queryClient.invalidateQueries({ queryKey: VISIT_KEY });
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <section
      aria-labelledby={titleId}
      className="flex flex-wrap items-center justify-between gap-4 border-rule border-y py-4"
    >
      <div className="flex items-start gap-3">
        <WarningAlt size={20} aria-hidden="true" className="mt-0.5 shrink-0 text-check" />
        <div className="flex flex-col gap-0.5">
          <h2 id={titleId} className="m-0 font-semibold text-check text-label">
            <Trans>Needs a check</Trans>
          </h2>
          <p className="m-0 text-muted">
            <Trans>{reason}. It stays out of auto until someone has looked at it.</Trans>
          </p>
          {failed && (
            <Alert tone="error" className="mt-2">
              <Trans>Could not mark the printer as checked. Try again.</Trans>
            </Alert>
          )}
        </div>
      </div>
      {canOperate && (
        <Button
          variant="brass"
          size="lg"
          isPending={pending}
          onPress={() => void confirm()}
          className="w-full desk:w-auto"
        >
          <Checkmark size={20} aria-hidden="true" />
          <Trans>Checked, ready to run</Trans>
        </Button>
      )}
    </section>
  );
}

/**
 * A finished print still on the bed (spec 4.2.5): nothing starts until a person clears the plate.
 * The clear names the run waiting on it (M2c R3), and "Cleared" has a menu for what became of the
 * parts: all rejected, some rejected, or cleared and printed again.
 */
export function PlateClearPanel({ printer, canOperate }: NeedsCheckPanelProps) {
  const titleId = useId();
  const holdNoteId = useId();
  const hold = useHold();
  const summary = useHoldSummary();
  const now = useNow();
  const [problem, setProblem] = useState<string | null>(null);
  if (printer.state !== 'awaiting_clear') return null;

  return (
    <section
      aria-labelledby={titleId}
      className="flex flex-wrap items-center justify-between gap-4 border-rule border-y py-4"
    >
      <div className="flex items-start gap-3">
        <CheckmarkOutline size={20} aria-hidden="true" className="mt-0.5 shrink-0 text-done" />
        <div className="flex flex-col gap-0.5">
          <h2 id={titleId} className="m-0 font-semibold text-done text-label">
            <Trans>Plate to clear</Trans>
          </h2>
          <p className="m-0 text-muted">
            <Trans>The print is done. Nothing starts here until the plate is cleared.</Trans>
          </p>
          {hold !== null && (
            <p id={holdNoteId} className="m-0 font-medium text-text">
              {endSentence(summary(hold, now))}{' '}
              <Trans>Leave the print on the bed until the hold ends.</Trans>
            </p>
          )}
          {problem !== null && (
            <Alert tone="error" className="mt-2">
              {problem}
            </Alert>
          )}
        </div>
      </div>
      {canOperate && (
        <ClearButton
          printer={printer}
          // The check above, when there is one, is the main action; this one comes after it.
          variant={printer.needsCheck === null ? 'brass' : 'plain'}
          size="lg"
          {...(hold === null ? {} : { describedBy: holdNoteId })}
          onProblem={setProblem}
          className="w-full desk:w-auto"
        />
      )}
    </section>
  );
}

/** M1 has no camera API: one quiet line keeps its place on the page (owner's note). */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="font-medium text-meta text-muted">{label}</span>
      {children}
    </div>
  );
}

const JOB_STATE_ICONS: Record<string, CarbonIconType> = {
  standby: CircleDash,
  printing: InProgress,
  paused: PauseOutline,
  complete: CheckmarkOutline,
  cancelled: StopOutline,
  error: MisuseOutline,
};

function useJobStateLook(): (state: string) => {
  label: string;
  tone: string;
  icon: CarbonIconType;
} {
  const { t } = useLingui();
  const names: Record<string, { label: string; tone: string }> = {
    standby: { label: t`Not started`, tone: 'text-muted' },
    printing: { label: t`Printing`, tone: 'text-busy' },
    paused: { label: t`Paused`, tone: 'text-pause' },
    complete: { label: t`Finished`, tone: 'text-done' },
    cancelled: { label: t`Cancelled`, tone: 'text-check' },
    error: { label: t`Failed`, tone: 'text-err' },
  };
  return (state) => ({
    ...(names[state] ?? { label: state, tone: 'text-muted' }),
    icon: JOB_STATE_ICONS[state] ?? CircleDash,
  });
}

/** Progress, end time and time left of the print running now, as large as the page allows. */
function RunningProgress({ printer, now }: { printer: PrinterView; now: Date }) {
  const { t } = useLingui();
  const time = useTimeText();
  const progress = printProgress(printer);
  const over = overrunS(printer, now);
  const overText = over === null ? null : time.pastEstimate(over);
  return (
    <div className="flex flex-col gap-3">
      <ProgressBar
        size="large"
        value={progress ?? (overText === null ? 0 : 1)}
        label={t`Progress`}
        overrun={overText !== null}
        {...(overText === null ? {} : { valueText: overText })}
      />
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span className="mono font-semibold text-heading">
          {progress === null ? '—' : `${Math.round(progress * 100)}%`}
        </span>
        {overText !== null ? (
          <StatusMark icon={Time} tone="text-check" label={overText} truncate={false} />
        ) : printer.endsAt === null ? (
          <span className="text-muted">
            <Trans>No end time yet</Trans>
          </span>
        ) : (
          <span className="inline-flex items-center gap-3">
            <span className="mono font-semibold text-heading">
              {time.clock(new Date(printer.endsAt), now)}
            </span>
            <span className="mono text-muted">
              {time.left(secondsUntil(new Date(printer.endsAt), now))}
            </span>
            <PrinterTimeSource printer={printer} />
          </span>
        )}
      </div>
      <SpoolRunoutMark printer={printer} now={now} wide />
    </div>
  );
}

/**
 * The print running now, which leads the page: a large bar, the end time or how far it is past the
 * estimate, the file and the print time against the estimate. Without one, the last print and its
 * result.
 */
export function PrintPanel({ printer, now }: { printer: PrinterView; now: Date }) {
  const { t } = useLingui();
  const api = useApi();
  const time = useTimeText();
  const jobState = useJobStateLook();
  const { job } = printer.snapshot;
  const current = job.state === 'printing' || job.state === 'paused';
  const open = useOpenRuns().get(printer.id);
  const last = useQuery(printerRunsQuery(api, printer.id, 1)).data?.[0];
  // A start under way has its own card above; the print before it would only mislead.
  if (startUnderWay(open)) return null;
  // The run behind the job, which names its plate; the job alone knows only the file.
  const run =
    current && open !== undefined
      ? open
      : last !== undefined && last.path === job.filename
        ? last
        : undefined;
  const title = run === undefined ? null : runTitle(run);
  const result = jobState(job.state);
  const printed = job.printDurationS === null ? null : time.duration(job.printDurationS);
  // A print still on counts its progress like the end; a past one keeps the printer's own.
  const shown = current ? printProgress(printer) : job.progress;
  // The whole time the end counts with: from finished prints when it does, else the slicer's.
  const totalS = (current ? printer.historyTotalS : null) ?? job.estimatedTotalS;
  const estimate = totalS === null ? null : time.duration(totalS);
  // What the file prints, while the plate is on the bed.
  const thumbnail = jobThumbnailUrl(printer);

  return (
    <Panel title={current ? t`Current print` : t`Last print`}>
      {job.filename === null ? (
        <p className="m-0 text-muted">
          <Trans>No print since the printer connected.</Trans>
        </p>
      ) : (
        <div className="flex flex-col gap-4 desk:flex-row desk:items-start">
          {thumbnail !== null && (
            <img
              src={thumbnail}
              alt={t`Thumbnail of ${job.filename}`}
              className="size-32 shrink-0 rounded-control border border-rule bg-field object-contain desk:size-40"
            />
          )}
          <div className="flex min-w-0 flex-1 flex-col gap-4">
            {printer.state === 'printing' && job.state === 'printing' ? (
              <RunningProgress printer={printer} now={now} />
            ) : (
              shown !== null && (
                <div className="flex flex-col gap-1.5">
                  <ProgressBar value={shown} label={t`Progress`} />
                  <span className="mono text-meta text-muted">{`${Math.round(shown * 100)}%`}</span>
                </div>
              )
            )}
            <div className="flex flex-wrap gap-x-8 gap-y-3">
              {title === null || run === undefined ? (
                <Fact label={t`File`}>
                  <span className="mono break-all">{job.filename}</span>
                </Fact>
              ) : (
                <Fact label={run.plate === null ? t`File` : t`Plate`}>
                  <PlateTitle
                    name={title}
                    file={job.filename}
                    version={run.plate?.versionNumber ?? null}
                    target={runTarget(run)}
                  />
                </Fact>
              )}
              <Fact label={t`State`}>
                <StatusMark
                  icon={result.icon}
                  tone={result.tone}
                  label={result.label}
                  truncate={false}
                />
              </Fact>
              <Fact label={t`Print time`}>
                <span className="mono">
                  {printed === null
                    ? '—'
                    : estimate === null
                      ? printed
                      : t`${printed} of ${estimate}`}
                </span>
              </Fact>
            </div>
          </div>
        </div>
      )}
    </Panel>
  );
}

/** The ring around a heater's icon: its circumference in the 60-unit box, at radius 26. */
const RING = 2 * Math.PI * 26;

/**
 * One heater (spec 4.1): its icon in a ring, the temperature and the target. The icon takes the
 * heating colour while the heater has a target and is grey without one; the ring's arc is the power,
 * roughly, as the owner asked, so there is no bar that jumps with every reading.
 */
function HeaterGauge({ heater }: { heater: PrinterView['snapshot']['heaters'][number] }) {
  const { i18n, t } = useLingui();
  const name = useHeaterName()(heater);
  const degrees = (value: number, digits: number) =>
    i18n.number(value, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const temperature = degrees(heater.temperature, 1);
  const target = degrees(heater.target, 0);
  const heating = heater.target > 0;
  const share =
    !heating || heater.power === null || heater.maxPower === null || heater.maxPower === 0
      ? null
      : Math.min(1, Math.max(0, heater.power / heater.maxPower));
  const percent = share === null ? 0 : Math.round(share * 100);
  const Icon =
    heater.kind === 'extruder'
      ? NozzleIcon
      : heater.kind === 'bed'
        ? HeatedBedIcon
        : TemperatureHot;
  return (
    <li data-heating={heating} className="flex min-w-0 items-center gap-3">
      <span
        className={`relative inline-flex size-15 shrink-0 items-center justify-center ${heating ? 'text-busy' : 'text-faint'}`}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 60 60"
          className="absolute inset-0 size-full -rotate-90"
        >
          <circle cx="30" cy="30" r="26" fill="none" strokeWidth="4" className="stroke-rule" />
          {share !== null && (
            <circle
              data-power={share}
              cx="30"
              cy="30"
              r="26"
              fill="none"
              stroke="currentColor"
              strokeWidth="4"
              strokeLinecap="round"
              // A sliver stays visible at the lowest power, so a heater that holds still shows its ring.
              strokeDasharray={`${Math.max(0.04, share) * RING} ${RING}`}
            />
          )}
        </svg>
        <Icon size={24} aria-hidden="true" />
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-muted">{name}</span>
        <span className="mono font-semibold text-heading">{t`${temperature} °C`}</span>
        <span className="mono text-meta text-muted">
          {heating ? t`target ${target} °C` : <Trans>off</Trans>}
          {share !== null && <span className="sr-only">{`, ${t`power ${percent}%`}`}</span>}
        </span>
      </span>
    </li>
  );
}

/** Each heater with its temperature, target and power (spec 4.1). */
export function HeatersPanel({ printer }: { printer: PrinterView }) {
  const { t } = useLingui();
  const heaters = printer.snapshot.heaters;
  return (
    <Panel title={t`Heaters`}>
      {heaters.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>No heaters reported yet.</Trans>
        </p>
      ) : (
        <ul className="m-0 grid list-none grid-cols-2 gap-x-3 gap-y-4 p-0">
          {heaters.map((heater) => (
            <HeaterGauge key={heater.id} heater={heater} />
          ))}
        </ul>
      )}
    </Panel>
  );
}

/** The latest notifications about this printer, from the notification centre. */
export function RecentEvents({ printerId, now }: { printerId: string; now: Date }) {
  const { t } = useLingui();
  const dates = useDates();
  const say = useNotificationText();
  const all = useQuery(recentNotificationsQuery(useApi()));
  const events = (all.data ?? []).filter((item) => item.printerId === printerId).slice(0, 6);
  const today = dates.day(now);

  return (
    <Panel title={t`Recent events`}>
      {all.data === undefined ? (
        <p className="m-0 text-muted">
          {all.isError ? (
            <Trans>Could not load the events.</Trans>
          ) : (
            <Trans>Loading the events…</Trans>
          )}
        </p>
      ) : events.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>Nothing has happened yet.</Trans>
        </p>
      ) : (
        <ul className="m-0 list-none p-0">
          {events.map((event) => {
            const at = new Date(event.createdAt);
            return (
              <li key={event.id} className="flex min-h-7 items-baseline gap-3">
                <time dateTime={event.createdAt} className="mono shrink-0 text-meta text-muted">
                  {dates.format(at, {
                    ...(dates.day(at) === today ? {} : { day: 'numeric', month: 'short' }),
                    hour: '2-digit',
                    minute: '2-digit',
                    hourCycle: 'h23',
                  })}
                </time>
                <span>{say(event)}</span>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}
