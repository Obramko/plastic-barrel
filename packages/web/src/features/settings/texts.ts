import type { MessageDescriptor } from '@lingui/core';
import { msg, plural } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import { SETTINGS, type SettingKey } from '@plastic-barrel/core';

/** The scheduler's settings, each with the description the screen shows next to its control. */
export const SCHEDULER_SETTING_KEYS = [
  'schedulerMode',
  'blockMarginPct',
  'blockMarginMin',
  'blockedPrintsCall',
  'preheatMin',
  'startMeshMin',
  'dropInMin',
  'spoolChangeMaxS',
  'fullSpoolG',
  'runoutIdleMaxMin',
] as const satisfies readonly SettingKey[];
export type SchedulerSettingKey = (typeof SCHEDULER_SETTING_KEYS)[number];

/**
 * What each scheduler setting means, in plain words. The screen resolves each one with the app
 * language (`i18n._`); the hook below gives them as text.
 */
export const SCHEDULER_HELP = {
  schedulerMode: msg`Whether printers in auto take plates from their queues by themselves. Off: people start every print.`,
  blockMarginPct: msg`The share of a plate’s duration, in percent, that must end before a print block starts, plus its overrun. The larger of this and the minimum margin applies.`,
  blockMarginMin: msg`The shortest margin, in minutes, that a plate must end before a print block starts, plus its overrun.`,
  blockedPrintsCall: msg`Whether a print that finishes on a blocked printer counts toward calling people to clear plates. Off means it does not count.`,
  preheatMin: msg`How many minutes the bed takes to heat up for a print. This is a conservative value the printer is guaranteed to stay within, never less.`,
  startMeshMin: msg`How many minutes the printer’s own bed mesh takes at the start of a print. The slicer’s estimate leaves it out, so it is added to every plate. This is a conservative value the printer is guaranteed to stay within, never less.`,
  dropInMin: msg`How many minutes a drop-in lasts when the person does not say how long they will stay.`,
  spoolChangeMaxS: msg`The longest a person takes to swap a spool, in seconds. A visit plans a spool change for this long.`,
  fullSpoolG: msg`The weight in grams assumed for a new spool after a swap, when Spoolman does not say.`,
  runoutIdleMaxMin: msg`The longest time, in minutes, a printer may stand idle after a spool runs out and still get advice about the runout.`,
} satisfies Record<SchedulerSettingKey, MessageDescriptor>;

/** The range a number setting accepts, from the registry the server validates with. */
export function bounds(key: SettingKey): { minValue: number; maxValue: number } {
  const type = SETTINGS[key].type;
  if (type.kind !== 'integer' && type.kind !== 'decimal') {
    throw new Error(`${key} is not a number setting`);
  }
  return { minValue: type.minimum, maxValue: type.maximum };
}

/** The size of one step of a decimal setting, such as 0.01 for hundredths of a millimetre. */
export function stepOf(key: SettingKey): number {
  const type = SETTINGS[key].type;
  if (type.kind !== 'decimal') throw new Error(`${key} is not a decimal setting`);
  return type.step;
}

/** What each setting means, in plain words, and how its values read. */
export function useSettingTexts() {
  const { t } = useLingui();
  const scheduler = Object.fromEntries(
    SCHEDULER_SETTING_KEYS.map((key) => [key, t(SCHEDULER_HELP[key])]),
  ) as Record<SchedulerSettingKey, string>;
  return {
    minutes: (count: number) =>
      t({ message: plural(count, { one: '# minute', other: '# minutes' }) }),
    printers: (count: number) =>
      t({ message: plural(count, { one: '# printer', other: '# printers' }) }),
    seconds: (count: number) =>
      t({ message: plural(count, { one: '# second', other: '# seconds' }) }),
    languageLabel: t`Language`,
    timeZoneLabel: t`Time zone`,
    toleranceLabel: t`Visit tolerance (minutes)`,
    chooseTogetherLabel: t`Wait for the rest of the visit (minutes)`,
    intervalLabel: t`Minimum time between visits (minutes)`,
    idleLabel: t`Printers allowed to stand idle`,
    clearingLabel: t`Clearing time per printer (seconds)`,
    clearingHelp: t`How long a person takes to clear one printer. Some people are faster, so it is a range.`,
    // Some languages inflect these to agree with the legend; the context keeps them apart.
    clearMinLabel: t({ context: 'clearing time', message: 'Shortest' }),
    clearMaxLabel: t({ context: 'clearing time', message: 'Longest' }),
    groupLabel: t`Grouping window (seconds)`,
    closedLabel: t`Messages already sent`,
    noticeLabel: t`Message about the next visit after (minutes)`,
    gatherLabel: t`Call when no other printer follows within (minutes)`,
    gatherHelp: t`The chats call people once a first group of the visit's printers is ready and no other printer becomes ready this soon, instead of waiting for the last one.`,
    nearLabel: t`Offer “I’ll go on the next one” within (minutes)`,
    nearHelp: t`When another printer becomes ready this soon after a call, the message names it and offers to go then instead. 0 never offers it.`,
    turnLabel: t`Call everyone else after (minutes)`,
    turnHelp: t`A call goes first to the person who cleared plates last today. When nobody answers this long, everyone else on site is called.`,
    freeLabel: t`Tell dispatchers of free printers after (minutes)`,
    freeHelp: t`A printer whose plate was cleared and that nothing starts is named to the people who start prints this long after, in one silent message per visit. 0 turns it off.`,
    printFinishedLabel: t`Also send each finished print on its own`,
    printFinishedHelp: t`The visit message lists the printers to clear. On, your chats also get “Print finished” for every printer, as before.`,
    deliveryLogLabel: t`Keep the record of sent messages (days)`,
    closedLeave: t`Leave as sent`,
    closedMark: t`Mark as closed`,
    // A choice of what to do, as the other two read; not a button that removes something now.
    closedRemove: t({ context: 'messages already sent', message: 'Remove' }),
    hostLimitLabel: t`Host board warning temperature (°C)`,
    mcuLimitLabel: t`MCU board warning temperature (°C)`,
    onMyWayLabel: t`Time to arrive after “I’m going” (minutes)`,
    backupIntervalLabel: t`Configuration backup interval (hours)`,
    backupKeepLabel: t`Configuration versions kept per file`,
    storageLegend: t`Storage`,
    storageImageLabel: t`Where new pictures are stored`,
    storageConfigLabel: t`Where new configuration backups are stored`,
    storageDisk: t`On the disk`,
    storageDatabase: t`In the database`,
    storageReserveLabel: t`Free space to keep (MiB)`,
    coolingLabel: t`Cooling before clearing (minutes)`,
    offlineLabel: t`Report a lost connection after (minutes)`,
    linkLossIdleLabel: t`Lost connection without a check, idle printer (seconds)`,
    linkLossPrintingLabel: t`Lost connection without a check, printing printer (minutes)`,
    leftOnLabel: t`Report a printer left on after (minutes)`,
    shiftEndLabel: t`Ask until when a person stays, before the shift end (minutes)`,
    shiftEndHelp: t`For a shift with a flexible end, the chat asks this long before the earliest end until when the person stays, while printers still need them. With 180 and a shift that may end at 18:00, the question comes at 15:00. 0 asks at the earliest end.`,
    colourToleranceLabel: t`Colour tolerance (ΔE)`,
    colourToleranceHelp: t`How far a spool’s colour may be from the colour an order asks for and still count as close, as a CIEDE2000 difference. About 2 is hard to tell apart, 10 is clearly another shade. An order can set its own.`,
    pausedHotLabel: t`A long pause with a hot nozzle`,
    pausedHotWarn: t`Warn the dispatchers`,
    pausedHotOff: t`Off`,
    pausedHotHelp: t`A print paused longer than the left-on time, with the nozzle still hot and nobody at the farm, is reported to the dispatchers at any hour. The farm never cools the nozzle itself.`,
    visitHeatLabel: t`Heat the nozzle for a visit`,
    visitHeatHelp: t`When someone says “I’m going”, a print paused because the filament ran out, jammed or has to be changed gets its nozzle heated to the print’s temperature. If nobody comes, the farm sets it back. Off until you switch it on: it heats a printer from afar.`,
    visitLightsLabel: t`Light the printers for a visit`,
    visitLightsHelp: t`When someone says “I’m going”, or starts clearing without saying so, the lights of the printers that wait for a person go on. Each goes off two minutes after its printer is done. A light someone watches, or one switched off by hand, is left as it is.`,
    on: t`On`,
    off: t`Off`,
    storageBackendHelp: t`These choices apply to new files only. Files already stored stay where they are.`,
    storageReserveHelp: t`Uploads are refused when the disk would have less free space than this, so the database and logs never run out of room.`,
    toleranceHelp: t`How long a visit may wait for more printers to finish, so one trip covers them.`,
    chooseTogetherHelp: t`A cleared printer that could take more than one plate waits this long at most for the other printers of the visit to be cleared, then they choose their plates together, so identical printers take the same plate. 0 lets each printer choose at once.`,
    intervalHelp: t`Never call people more often than this. Anyone can still go earlier, once the printers are ready. 0 means no limit.`,
    idleHelp: t`How many printers may stand idle before anyone is called. Anyone can still go for them.`,
    clearMinHelp: t`The quickest a printer is cleared. A visit starts earlier by this for each printer already waiting: with 9 printers waiting and 60 seconds each, 9 minutes before the last print ends.`,
    clearMaxHelp: t`The slowest a printer is cleared, for example 90 seconds. The scheduler will plan the next start with it, so it never promises a start too early.`,
    groupHelp: t`Notifications that arrive this close together go to a chat as one message. 0 sends each one at once.`,
    noticeHelp: t`This long after the last visit or print start at a location, the chats get a message with the next visit, once the new prints have settled. 0 turns the message off.`,
    noticeOff: t`off`,
    deliveryLogHelp: t`How long the farm keeps what each chat was sent and which buttons people pressed, to see how well the notifications work. The notifications themselves are kept.`,
    closedHelp: t`A notification stops being current when, for example, the plate is cleared. A channel can leave the messages it already sent, mark that line as closed, or remove it: the line goes, a message with nothing left open goes, and a message with nothing to close goes a day after it was sent.`,
    hostLimitHelp: t`A printer warns once when the computer it runs on gets this hot.`,
    mcuLimitHelp: t`A printer warns once when its controller board gets this hot.`,
    coolingHelp: t`How long a print cools on the bed after it ends before it is ready to clear. The next visit and its reminders wait for it. 0 turns cooling off.`,
    offlineHelp: t`A printer that comes back sooner is reported neither lost nor back. 0 reports it at once.`,
    linkLossIdleHelp: t`An idle printer that comes back sooner, with the same file and without a restart of its computer, needs no check. With 120, a printer on weak Wi-Fi that drops for 90 seconds comes back as it was. 0 asks for a check after every loss.`,
    linkLossPrintingHelp: t`A printer that comes back sooner and is still printing or paused is taken as it is. With 10, a printer that drops for 8 minutes mid-print needs no check, and one that is gone for 12 minutes does. 0 asks for a check after every loss.`,
    leftOnHelp: t`A printer with no print running or paused that keeps a heater or its motors on this long is reported, in case someone forgot to switch it off. The manager switches nothing off itself. 0 turns the check off.`,
    onMyWayHelp: t`Someone who answers “I’m going” to a visit reminder has this long to clear a plate or confirm a check. After that, everyone is reminded again.`,
    backupIntervalHelp: t`How often each printer’s configuration files are checked for changes. A printer is also checked whenever it connects.`,
    backupKeepHelp: t`A new version is kept only when a file changes. Older ones are deleted at the next backup.`,
    featuresLegend: t`Features`,
    featuresHelp: t`Turn off what this farm does not use. A switched-off feature leaves the menu and the screens.`,
    colourMatchLabel: t`Colour match (CIEDE2000)`,
    colourMatchHelp: t`How far a filament’s colour may be from a hex value in a colour rule of the kind “close to a colour”, as a CIEDE2000 difference. 1 is barely visible; 10 is a clearly different shade.`,
    scheduler,
  };
}
