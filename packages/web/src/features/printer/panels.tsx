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
  VideoOff,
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
import { HoldClearDialog } from '../../app/HoldClearDialog.tsx';
import { useHold, useHoldSummary } from '../../app/hold.ts';
import { PRINTERS_KEY, VISIT_KEY } from '../../app/printers.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ProgressBar } from '../../ui/ProgressBar.tsx';
import { Section } from '../../ui/Section.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { overrunS } from '../farm/attention.ts';
import { useCheckReason } from '../farm/states.tsx';
import { secondsUntil, useTimeText } from '../farm/time.ts';
import { useNotificationText } from '../notifications/kinds.tsx';
import { recentNotificationsQuery } from '../notifications/notifications.ts';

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
 * The full flow with clear tokens and the next plate comes in M2; this only marks the plate cleared.
 */
export function PlateClearPanel({ printer, canOperate }: NeedsCheckPanelProps) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const titleId = useId();
  const holdNoteId = useId();
  const hold = useHold();
  const summary = useHoldSummary();
  const now = useNow();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [asking, setAsking] = useState(false);
  if (printer.state !== 'awaiting_clear') return null;

  /** Records the cleared plate; resolves to whether the server took it. */
  async function record(): Promise<boolean> {
    const { data } = await api.POST('/api/printers/plate-cleared', {
      body: { ids: [printer.id] },
    });
    if (data === undefined) return false;
    queryClient.setQueryData<PrinterView[]>(PRINTERS_KEY, (list) =>
      data.reduce<PrinterView[] | undefined>((acc, view) => mergePrinter(acc, view), list),
    );
    void queryClient.invalidateQueries({ queryKey: VISIT_KEY });
    return true;
  }

  async function clear() {
    setPending(true);
    setFailed(false);
    try {
      setFailed(!(await record()));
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
          {failed && (
            <Alert tone="error" className="mt-2">
              <Trans>Could not mark the plate as cleared. Try again.</Trans>
            </Alert>
          )}
        </div>
      </div>
      {canOperate && (
        <Button
          // The check above, when there is one, is the main action; this one comes after it.
          variant={printer.needsCheck === null ? 'brass' : 'plain'}
          size="lg"
          isPending={pending}
          {...(hold === null ? {} : { 'aria-describedby': holdNoteId })}
          onPress={() => {
            if (hold === null) void clear();
            else setAsking(true);
          }}
          className="w-full desk:w-auto"
        >
          <Checkmark size={20} aria-hidden="true" />
          <Trans>Cleared</Trans>
        </Button>
      )}
      <HoldClearDialog
        hold={hold}
        isOpen={asking}
        onClose={() => setAsking(false)}
        onConfirm={async () =>
          (await record()) ? null : t`Could not mark the plate as cleared. Try again.`
        }
      />
    </section>
  );
}

/** M1 has no camera API: one quiet line keeps its place on the page (owner's note). */
export function CameraStub() {
  return (
    <p className="m-0 flex min-h-11 items-center gap-2 border-rule border-t pt-4 text-muted">
      <VideoOff size={16} aria-hidden="true" />
      <Trans>Camera in a later version</Trans>
    </p>
  );
}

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
  const { progress } = printer.snapshot.job;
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
          <span className="inline-flex items-baseline gap-3">
            <span className="mono font-semibold text-heading">
              {time.clock(new Date(printer.endsAt), now)}
            </span>
            <span className="mono text-muted">
              {time.left(secondsUntil(new Date(printer.endsAt), now))}
            </span>
          </span>
        )}
      </div>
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
  const time = useTimeText();
  const jobState = useJobStateLook();
  const { job } = printer.snapshot;
  const current = job.state === 'printing' || job.state === 'paused';
  const result = jobState(job.state);
  const printed = job.printDurationS === null ? null : time.duration(job.printDurationS);
  const estimate = job.estimatedTotalS === null ? null : time.duration(job.estimatedTotalS);

  return (
    <Panel title={current ? t`Current print` : t`Last print`}>
      {job.filename === null ? (
        <p className="m-0 text-muted">
          <Trans>No print since the printer connected.</Trans>
        </p>
      ) : (
        <>
          {printer.state === 'printing' && job.state === 'printing' ? (
            <RunningProgress printer={printer} now={now} />
          ) : (
            job.progress !== null && (
              <div className="flex flex-col gap-1.5">
                <ProgressBar value={job.progress} label={t`Progress`} />
                <span className="mono text-meta text-muted">{`${Math.round(job.progress * 100)}%`}</span>
              </div>
            )
          )}
          <div className="flex flex-wrap gap-x-8 gap-y-3">
            <Fact label={t`File`}>
              <span className="mono break-all">{job.filename}</span>
            </Fact>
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
        </>
      )}
    </Panel>
  );
}

/** Each heater with its temperature, target and power (spec 4.1). */
export function HeatersPanel({ printer }: { printer: PrinterView }) {
  const { i18n, t } = useLingui();
  const heaters = printer.snapshot.heaters;
  const name = (heater: PrinterView['snapshot']['heaters'][number]) =>
    heater.kind === 'bed' ? t`Bed` : heater.kind === 'extruder' ? t`Nozzle` : heater.id;
  const degrees = (value: number, digits: number) =>
    i18n.number(value, { minimumFractionDigits: digits, maximumFractionDigits: digits });

  return (
    <Panel title={t`Heaters`}>
      {heaters.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>No heaters reported yet.</Trans>
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {heaters.map((heater) => {
            const temperature = degrees(heater.temperature, 1);
            const target = degrees(heater.target, 0);
            const share =
              heater.power === null || heater.maxPower === null || heater.maxPower === 0
                ? null
                : Math.min(1, Math.max(0, heater.power / heater.maxPower));
            const percent = share === null ? 0 : Math.round(share * 100);
            const heaterName = name(heater);
            return (
              <li key={heater.id} className="flex flex-col gap-1.5">
                <div className="flex justify-between gap-2">
                  <span>{heaterName}</span>
                  <span className="mono text-right">
                    <span>{t`${temperature} °C`}</span>
                    <span className="text-muted">
                      {heater.target > 0 ? (
                        <>
                          {', '}
                          {t`target ${target} °C`}
                          {share !== null && (
                            <>
                              {', '}
                              {t`power ${percent}%`}
                            </>
                          )}
                        </>
                      ) : (
                        <>
                          {', '}
                          <Trans>off</Trans>
                        </>
                      )}
                    </span>
                  </span>
                </div>
                {share !== null && (
                  // The text above already gives the power; the bar is only a picture of it.
                  <div
                    aria-hidden="true"
                    className="field h-1.5 overflow-hidden rounded-full border-0"
                  >
                    <span
                      className="block h-1.5 rounded-full bg-muted"
                      style={{ width: `${percent}%` }}
                    />
                  </div>
                )}
              </li>
            );
          })}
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
