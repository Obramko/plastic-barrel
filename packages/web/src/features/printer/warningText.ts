import { useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import type { PrinterView } from '../../app/api.ts';
import { useCheckReason } from '../farm/states.tsx';

// Apart from the warnings panel, so the farm page can word warnings without loading the panel and
// the bed chart it draws.

/** One entry of a printer's log (`GET /api/printers/{id}/log`). */
export type PrinterLogEntry =
  paths['/api/printers/{id}/log']['get']['responses'][200]['content']['application/json'][number];
type Warning = PrinterView['warnings'][number];
export type LogItem = Omit<Warning, 'id' | 'raisedAt' | 'condition' | 'severity'> &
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
      case 'object_excluded':
        return t`Object excluded by ${subject}`;
      case 'homed':
        return t`Axes homed by ${subject}`;
      case 'moved':
        return t`Head moved by ${subject}`;
      case 'force_moved':
        return t`Forced move by ${subject}`;
      case 'console':
        return t`Console command by ${subject}`;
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
      case 'screws_measured':
        return t`Bed screws measured by ${subject}`;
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
  const checkReason = useCheckReason();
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
      case 'paused_hot_nozzle':
        return temperature === null
          ? t`Paused for a long time, the nozzle is still hot`
          : t`Paused for a long time, the nozzle is still at ${temperature} °C`;
      case 'nozzle_reset_while_printing':
        return temperature === null
          ? t`The print went on while the farm cooled the nozzle back; the farm heated it again`
          : t`The print went on while the farm cooled the nozzle back; the farm heated it to ${temperature} °C again`;
      case 'light_command':
        return t`Light: ${subject}`;
      case 'start_over_budget':
        return t`A print started over the power budget`;
      case 'start_over_heat':
        return warning.subject === null
          ? t`A print started over heaters left on`
          : t`${subject} started a print over heaters left on`;
      case 'start_in_repair':
        return warning.subject === null
          ? t`A print started in repair`
          : t`${subject} started a print in repair`;
      case 'start_over_preparation_heat':
        return t`A print started over the heat of the printer's own preparation`;
      case 'bed_check':
        switch (warning.subject) {
          case 'empty':
            return t`Before a print the camera saw an empty bed`;
          case 'not_empty':
            return t`Before a print the camera saw something on the bed; the print waited`;
          case 'cannot_tell':
            return t`Before a print the camera could not tell whether the bed was empty; the print went on`;
          default:
            return t`The look at the bed before a print failed; the print went on`;
        }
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
      case 'restart_armed':
        return warning.message === 'klipper'
          ? t`Klipper restart after the print asked by ${subject}`
          : t`Firmware restart after the print asked by ${subject}`;
      case 'restart_disarmed':
        return t`Restart after the print taken back by ${subject}`;
      case 'restart_after_print':
        if (warning.failed === true) {
          return t`The printer did not take the restart after the print`;
        }
        return warning.message === 'klipper'
          ? t`Klipper restarted after the print, as ${subject} asked`
          : t`Firmware restarted after the print, as ${subject} asked`;
      case 'paused':
        if (warning.subject === 'runout') return t`Paused: out of filament`;
        return warning.subject === 'jam' ? t`Paused: filament stuck` : t`Paused`;
      case 'klipper_restarted':
        return t`Klipper restarted`;
      case 'needs_check': {
        const reason = checkReason(subject);
        return t`Waiting for a check: ${reason}`;
      }
      case 'offline':
        return t`Offline`;
      case 'spool_archived':
        return t`Spool №${subject} archived in Spoolman: nothing was left on it`;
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
