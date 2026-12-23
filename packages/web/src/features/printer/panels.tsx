import {
  type CarbonIconType,
  Checkmark,
  CheckmarkOutline,
  CircleDash,
  InProgress,
  MisuseOutline,
  PauseOutline,
  StopOutline,
  Time,
  WarningAlt,
} from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { endSentence } from '@plastic-barrel/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { lazy, type ReactNode, Suspense, useId, useState } from 'react';
import { type PrinterView, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { mergePrinter } from '../../app/events.ts';
import { useHold, useHoldSummary } from '../../app/hold.ts';
import { PRINTERS_KEY, VISIT_KEY } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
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
import { PassProgress } from '../printing/PassBars.tsx';
import { PlateTitle } from '../printing/PlateTitle.tsx';
import { PrinterTimeSource } from '../printing/PrintTimeSource.tsx';
import { printerRunsQuery } from '../printing/queries.ts';
import { runTarget } from '../printing/RunLink.tsx';
import { useRepairLine } from '../printing/repairReasons.tsx';
import { runTitle, startUnderWay, useOpenRuns } from '../printing/useOpenRuns.ts';
import { HeaterGauge } from './HeaterGauge.tsx';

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
  const repairLine = useRepairLine()(printer, useNow());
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
          {repairLine !== null && <p className="m-0 font-medium text-text">{repairLine}</p>}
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
    // `min-w-0` lets a fact in a wrapping row narrow below its longest word, so a long file name
    // wraps on a phone instead of widening the page.
    <div className="flex min-w-0 flex-col gap-0.5">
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
  if (printer.passes != null && over === null) {
    return (
      <div className="flex flex-col gap-3">
        <PassProgress printer={printer} passes={printer.passes} now={now} />
        <SpoolRunoutMark printer={printer} now={now} wide />
      </div>
    );
  }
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
const ExcludeObjectDialog = lazy(() =>
  import('../control/ExcludeObjectDialog.tsx').then((module) => ({
    default: module.ExcludeObjectDialog,
  })),
);

/**
 * Opens the picture of the bed to exclude an object of the running print (12.4bo), for a printer
 * whose Klipper has `[exclude_object]` and a person who may cancel prints.
 */
function ExcludeObjectButton({ printer }: { printer: PrinterView }) {
  const me = useMe().data;
  const [open, setOpen] = useState(false);
  const state = printer.snapshot.job.state;
  if (state !== 'printing' && state !== 'paused') return null;
  if (!printer.capabilities.includes('exclude_object')) return null;
  if (me == null || !can(me, 'prints.cancel')) return null;
  return (
    <>
      <Button className="self-start" onPress={() => setOpen(true)}>
        <Trans>Exclude an object…</Trans>
      </Button>
      {open && (
        <Suspense fallback={null}>
          <ExcludeObjectDialog printer={printer} onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </>
  );
}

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
  // Of a past print that repeated its plate, the job's place in the file and its time for one pass
  // say nothing.
  const pastPasses = !current && run?.loop != null;
  // A print still on counts its progress like the end; a past one keeps the printer's own.
  const shown = current ? printProgress(printer) : pastPasses ? null : job.progress;
  // The whole time the end counts with: from finished prints when it does, else the slicer's.
  const onePassS = (current ? printer.historyTotalS : null) ?? job.estimatedTotalS;
  const passes = current ? (printer.passes ?? null) : null;
  // For a file that repeats its plate that time is of one pass, and the time printed is of all.
  const totalS =
    passes === null
      ? pastPasses
        ? null
        : onePassS
      : passes.planned === null || job.printDurationS === null || printer.remainingS === null
        ? null
        : job.printDurationS + printer.remainingS;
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
        // With a thumbnail: where the panel has room, the thumbnail stands beside the progress and
        // the facts; in a narrow column, such as a kiosk's at a large size, the progress runs
        // across the top and a smaller thumbnail stands beside the facts, listed one under another.
        <div className="@container">
          <div
            className={
              thumbnail === null
                ? 'flex flex-col gap-4'
                : "grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 [grid-template-areas:'progress_progress'_'thumb_facts'_'exclude_exclude'] @md:grid-rows-[auto_auto_auto_1fr] @md:[grid-template-areas:'thumb_progress'_'thumb_facts'_'thumb_exclude'_'thumb_.']"
            }
          >
            {thumbnail !== null && (
              <img
                src={thumbnail}
                alt={t`Thumbnail of ${job.filename}`}
                className="size-24 shrink-0 rounded-control border border-rule bg-field object-contain [grid-area:thumb] @md:size-40"
              />
            )}
            {/* Spaced by margins, not a row gap, so a row left empty takes no room. */}
            <div
              className={`min-w-0 [grid-area:progress] empty:hidden ${thumbnail === null ? '' : 'mb-4'}`}
            >
              {printer.state === 'printing' && job.state === 'printing' ? (
                <RunningProgress printer={printer} now={now} />
              ) : passes !== null ? (
                <PassProgress printer={printer} passes={passes} now={now} />
              ) : (
                shown !== null && (
                  <div className="flex flex-col gap-1.5">
                    <ProgressBar value={shown} label={t`Progress`} />
                    <span className="mono text-meta text-muted">{`${Math.round(shown * 100)}%`}</span>
                  </div>
                )
              )}
            </div>
            <div
              className={`min-w-0 [grid-area:facts] ${thumbnail === null ? 'flex flex-wrap gap-x-8 gap-y-3' : 'flex flex-col gap-3 @md:flex-row @md:flex-wrap @md:gap-x-8'}`}
            >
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
            {current && (
              <div
                className={`min-w-0 [grid-area:exclude] empty:hidden ${thumbnail === null ? '' : 'mt-4'}`}
              >
                <ExcludeObjectButton printer={printer} />
              </div>
            )}
          </div>
        </div>
      )}
    </Panel>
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
