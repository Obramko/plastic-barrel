import { Checkmark, CheckmarkFilled, Misuse, VideoOff, WarningAlt } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useId, useState } from 'react';
import { type PrinterView, useApi } from '../../app/api.ts';
import { mergePrinter } from '../../app/events.ts';
import { PRINTERS_KEY, VISIT_KEY } from '../../app/printers.ts';
import { Button } from '../../ui/Button.tsx';
import { PrintProgress, ProgressBar } from '../farm/PrinterTile.tsx';
import { useCheckReason } from '../farm/states.tsx';
import { useTimeText } from '../farm/time.ts';
import { useKindLook } from '../notifications/kinds.tsx';
import { notificationsQuery } from '../notifications/notifications.ts';

/** A titled panel on the printer page; the title names the region for assistive technology. */
export function Panel({
  title,
  aside,
  children,
  className = '',
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className={`panel flex flex-col gap-3.5 px-4 pt-4 pb-[18px] desk:px-5 ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id={titleId} className="m-0 font-semibold text-[16px]">
          {title}
        </h2>
        {aside}
      </div>
      {children}
    </section>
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
      className="flex flex-wrap items-center justify-between gap-4 rounded-panel bg-check-tint py-4 pr-4 pl-5 shadow-[inset_0_0_0_1px_rgb(242_148_82/0.35),var(--shadow-panel)]"
    >
      <div className="flex items-start gap-3">
        <WarningAlt size={20} aria-hidden="true" className="mt-0.5 shrink-0 text-check" />
        <div className="flex flex-col gap-0.5">
          <h2 id={titleId} className="m-0 font-semibold text-[16px]">
            <Trans>Needs a check</Trans>
          </h2>
          <p className="m-0 text-muted">
            <Trans>{reason}. It stays out of auto until someone has looked at it.</Trans>
          </p>
          {failed && (
            <p role="alert" className="m-0 mt-1 text-check">
              <Trans>Could not mark the printer as checked. Try again.</Trans>
            </p>
          )}
        </div>
      </div>
      {canOperate && (
        <Button
          variant="brass"
          isPending={pending}
          onPress={() => void confirm()}
          className="min-h-13 w-full text-[16px] desk:min-h-11 desk:w-auto desk:text-body"
        >
          <Checkmark size={20} aria-hidden="true" />
          <Trans>Checked, ready to run</Trans>
        </Button>
      )}
    </section>
  );
}

/** M1 has no camera API; the panel keeps its place on the page. */
export function CameraPanel() {
  const { t } = useLingui();
  return (
    <Panel title={t`Camera`}>
      <div className="well flex aspect-[16/5] flex-col items-center justify-center gap-2 text-faint desk:aspect-video">
        <VideoOff size={32} aria-hidden="true" />
        <span>
          <Trans>Camera in a later version</Trans>
        </span>
      </div>
    </Panel>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="nested flex flex-col gap-0.5 px-3 py-2.5">
      <span className="font-medium text-cap text-muted">{label}</span>
      <span className="mono text-[15px]">{children}</span>
    </div>
  );
}

function useJobStateName(): (state: string) => { label: string; tone: string } {
  const { t } = useLingui();
  const names: Record<string, { label: string; tone: string }> = {
    standby: { label: t`Not started`, tone: 'text-muted' },
    printing: { label: t`Printing`, tone: 'text-busy' },
    paused: { label: t`Paused`, tone: 'text-pause' },
    complete: { label: t`Finished`, tone: 'text-done' },
    cancelled: { label: t`Cancelled`, tone: 'text-check' },
    error: { label: t`Failed`, tone: 'text-err' },
  };
  return (state) => names[state] ?? { label: state, tone: 'text-muted' };
}

/** The print running now, or the last one the printer reported. */
export function JobPanel({ printer, now }: { printer: PrinterView; now: Date }) {
  const { t } = useLingui();
  const time = useTimeText();
  const jobState = useJobStateName();
  const { job } = printer.snapshot;
  const current = job.state === 'printing' || job.state === 'paused';
  const result = jobState(job.state);

  return (
    <Panel
      title={current ? t`Current job` : t`Last job`}
      aside={
        job.filename !== null && (
          <span className="mono min-w-0 truncate text-cap text-muted">{job.filename}</span>
        )
      }
    >
      {job.filename === null ? (
        <p className="m-0 text-muted">
          <Trans>No print since the printer connected.</Trans>
        </p>
      ) : (
        <>
          {job.state === 'printing' ? (
            <PrintProgress printer={printer} now={now} />
          ) : (
            job.progress !== null && (
              <div className="flex flex-col gap-1.5">
                <ProgressBar progress={job.progress} label={t`Progress`} />
                <span className="mono text-cap text-muted">{`${Math.round(job.progress * 100)}%`}</span>
              </div>
            )
          )}
          <div className="grid grid-cols-2 gap-3 min-[701px]:grid-cols-3">
            <div className="nested flex flex-col gap-0.5 px-3 py-2.5">
              <span className="font-medium text-cap text-muted">
                <Trans>State</Trans>
              </span>
              <span className={`font-medium ${result.tone}`}>{result.label}</span>
            </div>
            <Fact label={t`Printed for`}>
              {job.printDurationS === null ? '—' : time.duration(job.printDurationS)}
            </Fact>
            <Fact label={t`Slicer estimate`}>
              {job.estimatedTotalS === null ? '—' : time.duration(job.estimatedTotalS)}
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
                  <div aria-hidden="true" className="well h-1.5 overflow-hidden rounded-[3px]">
                    <span
                      className="block h-1.5 rounded-[3px] bg-linear-to-r from-[#4e9fd3] to-[#d98b5a]"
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

function useCapabilityNames(): Record<string, string> {
  const { t } = useLingui();
  return {
    status: t`Live status`,
    heater_power: t`Heater power`,
    console_respond: t`Console messages`,
    exclude_object: t`Exclude object`,
    webcams: t`Webcam`,
    spoolman: t`Spoolman`,
    filament_sensor: t`Filament sensor`,
    filament_motion_sensor: t`Filament motion sensor`,
  };
}

function useConnectionWords() {
  const { t } = useLingui();
  const connection: Record<string, string> = {
    online: t`online`,
    connecting: t`connecting`,
    unreachable: t`does not answer`,
    auth_failed: t`refused the API key`,
  };
  const klippy: Record<string, string> = {
    ready: t`ready`,
    startup: t`starting`,
    shutdown: t`shut down`,
    error: t`error`,
    disconnected: t`not connected`,
  };
  return {
    connection: (state: string) => connection[state] ?? state,
    klippy: (state: string | null) => (state === null ? '—' : (klippy[state] ?? state)),
  };
}

export interface DetailsPanelProps {
  printer: PrinterView;
  /** Only for `printers.manage`; undefined while it loads or for other users. */
  baseUrl?: string;
  actions?: ReactNode;
}

/** How the printer is connected and what it can do. */
export function DetailsPanel({ printer, baseUrl, actions }: DetailsPanelProps) {
  const { t } = useLingui();
  const words = useConnectionWords();
  const capabilityNames = useCapabilityNames();
  const { connection, klippy } = printer.snapshot;
  const online = connection === 'online';
  const known = Object.keys(capabilityNames);
  const extra = printer.capabilities.filter((capability) => !known.includes(capability));

  const row = (label: string, value: ReactNode) => (
    <div className="flex justify-between gap-3">
      <span className="text-muted">{label}</span>
      <span className="min-w-0 text-right">{value}</span>
    </div>
  );

  return (
    <Panel title={t`Connection`}>
      <div className="flex flex-col gap-2.5">
        {row(
          t`Moonraker`,
          <span className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className={`size-[7px] rounded-full ${online ? 'bg-done' : connection === 'connecting' ? 'bg-check' : 'bg-off'}`}
            />
            {words.connection(connection)}
          </span>,
        )}
        {row(t`Klipper`, words.klippy(klippy))}
        {baseUrl !== undefined &&
          row(t`Address`, <span className="mono break-all text-cap">{baseUrl}</span>)}
      </div>
      <div className="flex flex-col gap-1 border-line border-t pt-2.5">
        <span className="font-medium text-cap text-muted">
          <Trans>What it can do</Trans>
        </span>
        {online ? (
          <ul className="m-0 flex list-none flex-col p-0">
            {[...known, ...extra].map((capability) => {
              const has = printer.capabilities.includes(capability);
              return (
                <li key={capability} className="flex min-h-7 items-center gap-2">
                  {has ? (
                    <CheckmarkFilled size={16} aria-hidden="true" className="text-done" />
                  ) : (
                    <Misuse size={16} aria-hidden="true" className="text-faint" />
                  )}
                  <span className={has ? '' : 'text-muted'}>
                    {capabilityNames[capability] ?? capability}
                  </span>
                  <span className="sr-only">{has ? t`supported` : t`not supported`}</span>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="m-0 text-muted">
            <Trans>The printer reports what it can do once it is online.</Trans>
          </p>
        )}
      </div>
      {actions}
    </Panel>
  );
}

/** The latest notifications about this printer, from the notification centre. */
export function RecentEvents({ printerId, now }: { printerId: string; now: Date }) {
  const { i18n, t } = useLingui();
  const look = useKindLook();
  const all = useQuery(notificationsQuery(useApi(), false));
  const events = (all.data ?? []).filter((item) => item.printerId === printerId).slice(0, 6);
  const today = now.toDateString();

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
                <time dateTime={event.createdAt} className="mono shrink-0 text-cap text-muted">
                  {i18n.date(at, {
                    ...(at.toDateString() === today ? {} : { day: 'numeric', month: 'short' }),
                    hour: '2-digit',
                    minute: '2-digit',
                    hourCycle: 'h23',
                  })}
                </time>
                <span>{look(event.kind).text}</span>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}
