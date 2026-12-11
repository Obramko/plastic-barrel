import { useLingui } from '@lingui/react/macro';

/**
 * The reasons a repeat of the last print did not start, as a short list ("the spool may run short,
 * a print block is in force"). A code from a newer server is left out; with none known the text is
 * empty.
 */
export function useRepeatReasons(): (codes: readonly string[]) => string {
  const { t } = useLingui();
  const reasons: Record<string, string> = {
    needs_check: t`the printer needs a check`,
    not_cleared: t`the plate is not cleared`,
    restart_waiting: t`the printer restarts once it is free, as a person asked`,
    no_filament: t`the printer has no filament`,
    print_blocked: t`a print block is in force`,
    power_busy: t`no power is free to heat the bed`,
    other_profile: t`the plate is for another printer profile`,
    bed_too_small: t`the plate does not fit the bed`,
    too_many_tools: t`the plate needs more tools than the printer has`,
    no_file: t`the plate version has no file`,
    not_printable: t`the plate version cannot be printed`,
    waiting_upload: t`the file waits to be linked to a plate`,
    copy_mode: t`the file is sliced for copy or mirror mode`,
    mode_mismatch: t`the file is for another printer mode`,
    one_off_pause_change: t`the file needs filament changes at a pause, which need a plate`,
    offline: t`the printer is offline`,
    printing: t`the printer is printing`,
    paused: t`the print is paused`,
    heating: t`the printer is heating`,
    out_of_service: t`the printer is out of service`,
    start_in_progress: t`a start is under way`,
    not_linked: t`the loaded filament is not linked to the plate’s filament`,
    colour_refused: t`the loaded filament does not suit an order`,
    may_run_short: t`the spool may run short`,
    spool_unknown: t`the filament on the printer is not known`,
    not_on_list: t`the plate’s filament profile is not on the printer’s list`,
    several_tools: t`the plate prints with several tools, so the spools are picked in the start dialog`,
    no_version: t`the last print has no plate version to repeat`,
    file_gone: t`the one-off file of the last print was deleted`,
    start_failed: t`the start failed unexpectedly`,
  };
  return (codes) => codes.flatMap((code) => reasons[code] ?? []).join(', ');
}
