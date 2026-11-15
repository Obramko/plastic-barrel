import { useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import type { PrinterView } from '../../app/api.ts';
import { useBytes } from '../../app/units.ts';
import { Alert } from '../../ui/Alert.tsx';
import { useMillimetres } from './BedChart.tsx';

/** One entry of a printer's log (`GET /api/printers/{id}/log`). */
export type PrinterLogEntry =
  paths['/api/printers/{id}/log']['get']['responses'][200]['content']['application/json'][number];
type Warning = PrinterView['warnings'][number];
type LogItem = Omit<Warning, 'id' | 'raisedAt' | 'condition' | 'severity'> &
  Pick<PrinterLogEntry, 'condition' | 'severity'> &
  Partial<Pick<PrinterLogEntry, 'failed'>>;

/**
 * What a person did to the printer from the farm (printer control spec 9.2), naming them; null for
 * any other entry. The entry's message, shown under it, says what was sent or the printer's answer.
 */
function useControlText(): (entry: LogItem) => string | null {
  const { t } = useLingui();
  return (entry) => {
    const subject = entry.subject ?? '';
    switch (entry.condition) {
      case 'print_paused':
        return t`Print paused by ${subject}`;
      case 'print_cancelled':
        return t`Print cancelled by ${subject}`;
      case 'homed':
        return t`Axes homed by ${subject}`;
      case 'moved':
        return t`Head moved by ${subject}`;
      case 'motors_off':
        return t`Motors switched off by ${subject}`;
      case 'babystep':
        return t`Z offset changed by ${subject}`;
      case 'filament_loaded':
        return t`Filament loaded by ${subject}`;
      case 'filament_unloaded':
        return t`Filament unloaded by ${subject}`;
      case 'levelled':
        return t`Gantry levelled by ${subject}`;
      case 'bed_mesh':
        return t`Bed mesh probed by ${subject}`;
      case 'cold_pull':
        return t`Cold pull run by ${subject}`;
      case 'config_saved':
        return t`Saved to the printer's config by ${subject}`;
      case 'macro':
        return t`Macro run by ${subject}`;
      case 'fan_set':
        return t`Fan speed set by ${subject}`;
      default:
        return null;
    }
  };
}

/** A warning in plain words, naming the stepper or the measured temperature where there is one. */
export function useWarningText(): (warning: LogItem) => string {
  const { i18n, t } = useLingui();
  const action = useControlText();
  return (warning) => {
    const done = action(warning);
    if (done !== null) return warning.failed === true ? t`The printer refused: ${done}` : done;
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
      case 'file_deleted':
        return warning.message === 'others'
          ? t`Deleted ${subject}, a file the manager did not put there, to keep space free`
          : t`Deleted ${subject} to keep space free`;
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
  const bytes = useBytes();
  return (warning, printer, open) => {
    const { subject, value } = warning;
    // The message says whose file it was, which the line above already tells.
    if (warning.condition === 'file_deleted') {
      if (value === null) return null;
      const free = bytes(value);
      return t`${free} was free`;
    }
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
