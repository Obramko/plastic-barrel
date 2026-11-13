import { CheckmarkOutline, DocumentView, MisuseOutline, WarningAlt } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { type Api, ApiError, type PrinterView, useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { PRINTERS_KEY } from '../../app/printers.ts';
import { Alert } from '../../ui/Alert.tsx';
import { useMillimetres } from './BedChart.tsx';
import { Panel } from './panels.tsx';

/** One entry of a printer's log (`GET /api/printers/{id}/log`). */
export type PrinterLogEntry =
  paths['/api/printers/{id}/log']['get']['responses'][200]['content']['application/json'][number];
type Warning = PrinterView['warnings'][number];
type LogItem = Omit<Warning, 'id' | 'raisedAt' | 'condition' | 'severity'> &
  Pick<PrinterLogEntry, 'condition' | 'severity'>;

/** Conditions that are a moment in the log rather than trouble that lasts, as the core rules. */
const MOMENTS: ReadonlySet<string> = new Set([
  'host_under_voltage_since_boot',
  'config_changed',
  'config_unread',
  'light_command',
  'archived',
  'restored',
  'start_over_budget',
  'start_over_heat',
  'emergency_stop',
  'klipper_restart',
  'firmware_restart',
  'heaters_off',
  'print_resumed',
  'spool_archived',
]);

/** How many log entries the printer page shows. */
const LOG_SHOWN = 20;
/** A fallback for a log that changed in a way no printer update shows, such as a cleared entry. */
const LOG_REFRESH_MS = 60_000;

export function logKey(id: string) {
  return [...PRINTERS_KEY, id, 'log'] as const;
}

export function logQuery(api: Api, id: string) {
  return queryOptions({
    queryKey: logKey(id),
    queryFn: async () => {
      const { data, response } = await api.GET('/api/printers/{id}/log', {
        params: { path: { id }, query: { limit: LOG_SHOWN } },
      });
      if (data === undefined) throw new ApiError('GET log', response.status);
      return data;
    },
    refetchInterval: LOG_REFRESH_MS,
  });
}

/** A warning in plain words, naming the stepper or the measured temperature where there is one. */
export function useWarningText(): (warning: LogItem) => string {
  const { i18n, t } = useLingui();
  return (warning) => {
    const subject = warning.subject ?? '';
    const temperature =
      warning.value === null
        ? null
        : i18n.number(warning.value, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    switch (warning.condition) {
      case 'host_under_voltage':
        return t`Low voltage on the host board`;
      case 'host_under_voltage_since_boot':
        return t`The host board had low voltage since it started`;
      case 'host_throttled':
        return t`The host board is throttling`;
      case 'host_overheating':
        return temperature === null
          ? t`The host board is overheating`
          : t`The host board is overheating: ${temperature} °C`;
      case 'mcu_overheating':
        return temperature === null
          ? t`The MCU board is overheating`
          : t`The MCU board is overheating: ${temperature} °C`;
      case 'driver_overheating':
        return t`The stepper driver of ${subject} is overheating`;
      case 'driver_overheated':
        return t`The stepper driver of ${subject} overheated`;
      case 'driver_short_circuit':
        return t`The stepper driver of ${subject} reports a short circuit`;
      case 'software_warning':
        return t`The printer software warns about something`;
      case 'klipper_shutdown':
        return t`Klipper shut down`;
      case 'klipper_error':
        return t`Klipper stopped with an error`;
      case 'bed_out_of_level':
        return t`The bed is out of level`;
      case 'config_changed':
        return t`Configuration files changed: ${subject}`;
      case 'config_unread':
        return t`The printer did not send these configuration files: ${subject}`;
      case 'light_stuck_on':
        return t`Could not switch the light off: ${subject}`;
      case 'spoolman_mismatch':
        return t`The printer uses another Spoolman than the farm`;
      case 'left_on':
        return t`No print, but a heater or the motors are on`;
      case 'light_command':
        return t`Light: ${subject}`;
      case 'start_over_budget':
        return t`A print started over the power budget`;
      case 'start_over_heat':
        return warning.subject === null
          ? t`A print started over heaters left on`
          : t`${subject} started a print over heaters left on`;
      case 'heaters_off':
        return warning.subject === null
          ? t`Heaters turned off`
          : t`Heaters turned off by ${subject}`;
      case 'print_resumed':
        return warning.subject === null ? t`Print resumed` : t`Print resumed by ${subject}`;
      case 'emergency_stop':
        return warning.subject === null ? t`Emergency stop` : t`Emergency stop by ${subject}`;
      case 'klipper_restart':
        return warning.subject === null ? t`Klipper restarted` : t`Klipper restarted by ${subject}`;
      case 'firmware_restart':
        return warning.subject === null
          ? t`Firmware restarted`
          : t`Firmware restarted by ${subject}`;
      case 'paused':
        if (warning.subject === 'runout') return t`Paused: out of filament`;
        return warning.subject === 'jam' ? t`Paused: filament stuck` : t`Paused`;
      case 'spool_archived':
        return t`Spool #${subject} archived in Spoolman: nothing was left on it`;
      case 'archived':
        return warning.subject === null ? t`Archived` : t`Archived by ${subject}`;
      case 'restored':
        return warning.subject === null ? t`Restored` : t`Restored by ${subject}`;
      default:
        return t`A hardware warning`;
    }
  };
}

/**
 * The line under a warning. For a bed out of level it is built from the numbers, in the reader's
 * language and number format, not taken from the server's English text: a warning that is still
 * open is judged by the printer's current limit for its kind, so the deviation comes with that
 * limit; one that has cleared shows the deviation alone, as the limit may have changed since. Any
 * other warning, or one without numbers, shows the server's words. An archived printer has no live
 * view, so its entries are judged as cleared ones are.
 */
export function useWarningDetail(): (
  warning: LogItem,
  printer: PrinterView | null,
  open: boolean,
) => string | null {
  const { t } = useLingui();
  const mm = useMillimetres();
  return (warning, printer, open) => {
    const { subject, value } = warning;
    if (
      warning.condition !== 'bed_out_of_level' ||
      value === null ||
      (subject !== 'controlled' && subject !== 'quick')
    ) {
      return warning.message;
    }
    const deviation = mm.deviation(value);
    if (!open || printer === null) return deviation;
    const limit = mm.limit(
      subject === 'controlled' ? printer.bedLevel.limitMm : printer.bedLevel.quickLimitMm,
    );
    return t`${deviation} over the ${limit} limit`;
  };
}

function useWhen(): (iso: string) => string {
  const dates = useDates();
  return (iso) => {
    const at = new Date(iso);
    return dates.format(at, {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
  };
}

/**
 * What the printer reports about its own hardware right now, near the top of the page. Nothing when
 * all is well.
 */
export function ActiveWarnings({ printer }: { printer: PrinterView }) {
  const say = useWarningText();
  const detail = useWarningDetail();
  if (printer.warnings.length === 0) return null;
  const critical = printer.warnings.some((warning) => warning.severity === 'critical');
  return (
    <Alert tone={critical ? 'error' : 'warning'}>
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {printer.warnings.map((warning) => {
          const line = detail(warning, printer, true);
          return (
            <li key={warning.id}>
              {say(warning)}
              {line !== null && <span className="block break-words text-muted">{line}</span>}
            </li>
          );
        })}
      </ul>
    </Alert>
  );
}

/**
 * The entries of a printer's log, newest first, as the printer page and the page of an archived
 * printer show them. `printer` is the live view, which an archived printer does not have.
 */
export function LogEntries({
  entries,
  printer,
}: {
  entries: readonly PrinterLogEntry[];
  printer: PrinterView | null;
}) {
  const say = useWarningText();
  const detail = useWarningDetail();
  const when = useWhen();
  return (
    <ul className="m-0 flex list-none flex-col p-0">
      {entries.map((entry) => {
        const Icon =
          entry.severity === 'critical'
            ? MisuseOutline
            : entry.severity === 'info'
              ? DocumentView
              : WarningAlt;
        const tone =
          entry.clearedAt !== null || entry.severity === 'info'
            ? 'text-muted'
            : entry.severity === 'critical'
              ? 'text-err'
              : 'text-check';
        const line = detail(entry, printer, entry.clearedAt === null);
        const raised = when(entry.raisedAt);
        const cleared = entry.clearedAt === null ? null : when(entry.clearedAt);
        return (
          <li
            key={entry.id}
            className="flex items-start gap-3 border-rule border-t py-2 first:border-t-0"
          >
            <Icon size={16} aria-hidden="true" className={`mt-0.5 shrink-0 ${tone}`} />
            <div className="flex min-w-0 flex-col gap-0.5">
              <span>{say(entry)}</span>
              {line !== null && (
                <span className="mono break-words text-meta text-muted">{line}</span>
              )}
              <span className="text-meta text-muted">
                {MOMENTS.has(entry.condition) ? (
                  <Trans>Noticed {raised}</Trans>
                ) : cleared === null ? (
                  <Trans>Since {raised}, still there</Trans>
                ) : (
                  <Trans>
                    From {raised} to {cleared}
                  </Trans>
                )}
              </span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The printer's log: each warning it reported, when it began and whether it has cleared, and its
 * configuration changes. A new or cleared warning on the printer brings the log up to date at once.
 */
export function HealthPanel({ printer }: { printer: PrinterView }) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const log = useQuery(logQuery(api, printer.id));
  const openIds = printer.warnings.map((warning) => warning.id).join(',');
  // The query fetches on mount by itself; only a later change of the open set fetches again.
  const seenIds = useRef(openIds);

  useEffect(() => {
    if (seenIds.current === openIds) return;
    seenIds.current = openIds;
    void queryClient.invalidateQueries({ queryKey: logKey(printer.id) });
  }, [openIds, printer.id, queryClient]);

  return (
    <Panel title={t`Printer log`}>
      {log.data === undefined ? (
        <p className="m-0 text-muted">
          {log.isError ? (
            <Trans>Could not load the printer log.</Trans>
          ) : (
            <Trans>Loading the printer log…</Trans>
          )}
        </p>
      ) : log.data.length === 0 ? (
        <p className="m-0 flex items-center gap-2 text-muted">
          <CheckmarkOutline size={16} aria-hidden="true" className="text-done" />
          <Trans>Nothing logged yet: no problems reported and no configuration changes.</Trans>
        </p>
      ) : (
        <LogEntries entries={log.data} printer={printer} />
      )}
    </Panel>
  );
}
