import { CheckmarkOutline, DocumentView, MisuseOutline, WarningAlt } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { type Api, ApiError, type PrinterView, useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { useWarningDetail } from './ActiveWarnings.tsx';
import { logKey } from './logKey.ts';
import { Panel } from './panels.tsx';
import { type PrinterLogEntry, useWarningText } from './warningText.ts';

export type { PrinterLogEntry } from './warningText.ts';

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
  'start_in_repair',
  'start_over_preparation_heat',
  'emergency_stop',
  'klipper_restart',
  'firmware_restart',
  'heaters_off',
  'print_resumed',
  'spool_archived',
  'spool_corrected',
  'file_deleted',
  'print_paused',
  'print_cancelled',
  'object_excluded',
  'homed',
  'moved',
  'force_moved',
  'console',
  'motors_off',
  'babystep',
  'filament_loaded',
  'filament_unloaded',
  'levelled',
  'bed_mesh',
  'screws_measured',
  'cold_pull',
  'config_saved',
  'macro',
  'fan_set',
  'restart_armed',
  'restart_disarmed',
  'restart_after_print',
  'klipper_restarted',
]);

/** How many log entries the printer page shows. */
const LOG_SHOWN = 20;
/** A fallback for a log that changed in a way no printer update shows, such as a cleared entry. */
const LOG_REFRESH_MS = 60_000;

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
