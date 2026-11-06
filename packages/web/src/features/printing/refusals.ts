import { useLingui } from '@lingui/react/macro';

/** What a refusal of a start means to the person who pressed Print (M2b spec 5.3). */
export function useRefusalText(printerName: string): (refusal: string) => string {
  const { t } = useLingui();
  const texts: Record<string, string> = {
    other_profile: t`This file was sliced for another printer profile than ${printerName}'s.`,
    bed_too_small: t`The objects of this file do not fit the bed of ${printerName}.`,
    too_many_tools: t`This file needs more tools than ${printerName} has.`,
    several_tools: t`Several tools: from the next update.`,
    no_file: t`This version has no file to print.`,
    waiting_upload: t`This file still waits for someone to link it.`,
    copy_mode: t`This file sets copy or mirror mode, which the manager does not start.`,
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
    override_needed: t`Your account may not do this.`,
  };
  return (refusal) => texts[refusal] ?? t`${printerName} refused the start.`;
}
