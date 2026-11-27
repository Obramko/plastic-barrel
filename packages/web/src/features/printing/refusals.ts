import { useLingui } from '@lingui/react/macro';
import type { BedOverrun } from './queries.ts';

/** What a refusal of a start means to the person who pressed Print (M2b spec 5.3). */
export function useRefusalText(
  printerName: string,
): (refusal: string, overrun?: BedOverrun) => string {
  const { t, i18n } = useLingui();
  const texts: Record<string, string> = {
    other_profile: t`This file was sliced for another printer profile than ${printerName}'s.`,
    bed_too_small: t`The objects of this file do not fit the bed of ${printerName}.`,
    too_many_tools: t`This file needs more tools than ${printerName} has.`,
    no_file: t`This version has no file to print.`,
    not_printable: t`This version has no file, print time or bed temperature.`,
    waiting_upload: t`This file still waits for someone to link it.`,
    copy_mode: t`This file sets copy or mirror mode, which the manager does not start.`,
    mode_mismatch: t`The file is for another printer mode.`,
    one_off_pause_change: t`Filament changes at a pause need a plate.`,
    offline: t`${printerName} is offline.`,
    printing: t`${printerName} is printing.`,
    paused: t`${printerName} is paused.`,
    heating: t`${printerName} is heating for something else.`,
    out_of_service: t`${printerName} is out of service.`,
    start_in_progress: t`A start is under way on ${printerName}.`,
    print_writes_off: t`Printing from the manager is off for ${printerName} on this server.`,
    print_blocked: t`A print block is in force on ${printerName}.`,
    needs_check: t`${printerName} needs a check.`,
    not_cleared: t`The plate of ${printerName} is not cleared.`,
    restart_waiting: t`${printerName} restarts once it is free, and starts nothing before that.`,
    no_filament: t`${printerName} has no filament. Load a spool first.`,
    override_needed: t`Your account may not do this.`,
  };
  function overrunText({ axis, side, objectsMm, printerMm }: NonNullable<BedOverrun>): string {
    const mm = (value: number) => i18n.number(value, { maximumFractionDigits: 2 });
    const objects = mm(objectsMm);
    const limit = mm(printerMm);
    const letter = axis.toUpperCase();
    return side === 'max'
      ? t`The objects reach ${objects} mm on ${letter}, and ${printerName} reaches ${limit} mm.`
      : t`The objects start at ${objects} mm on ${letter}, and ${printerName} starts at ${limit} mm.`;
  }
  return (refusal, overrun) => {
    if (refusal === 'bed_too_small' && overrun != null) return overrunText(overrun);
    return texts[refusal] ?? t`${printerName} refused the start.`;
  };
}
