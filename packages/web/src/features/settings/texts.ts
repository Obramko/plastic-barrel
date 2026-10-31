import { plural } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import { SETTINGS, type SettingKey } from '@plastic-barrel/core';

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
    intervalLabel: t`Minimum time between visits (minutes)`,
    idleLabel: t`Printers allowed to stand idle`,
    clearingLabel: t`Clearing time per printer (seconds)`,
    clearingHelp: t`How long a person takes to clear one printer. Some people are faster, so it is a range.`,
    // Some languages inflect these to agree with the legend; the context keeps them apart.
    clearMinLabel: t({ context: 'clearing time', message: 'Shortest' }),
    clearMaxLabel: t({ context: 'clearing time', message: 'Longest' }),
    groupLabel: t`Telegram grouping window (seconds)`,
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
    storageBackendHelp: t`The two choices apply to new files only. Files already stored stay where they are.`,
    storageReserveHelp: t`Uploads are refused when the disk would have less free space than this, so the database and logs never run out of room.`,
    toleranceHelp: t`How long a visit may wait for more printers to finish, so one trip covers them.`,
    intervalHelp: t`Never call people more often than this. Anyone can still go earlier, once the printers are ready. 0 means no limit.`,
    idleHelp: t`How many printers may stand idle before anyone is called. Anyone can still go for them.`,
    clearMinHelp: t`The quickest a printer is cleared. A visit starts earlier by this for each printer already waiting: with 9 printers waiting and 60 seconds each, 9 minutes before the last print ends.`,
    clearMaxHelp: t`The slowest a printer is cleared, for example 90 seconds. The scheduler will plan the next start with it, so it never promises a start too early.`,
    groupHelp: t`Notifications that arrive this close together go to a chat as one message. 0 sends each one at once.`,
    hostLimitHelp: t`A printer warns once when the computer it runs on gets this hot.`,
    mcuLimitHelp: t`A printer warns once when its controller board gets this hot.`,
    coolingHelp: t`How long a print cools on the bed after it ends before it is ready to clear. The next visit and its reminders wait for it. 0 turns cooling off.`,
    offlineHelp: t`A printer that comes back sooner is reported neither lost nor back. 0 reports it at once.`,
    onMyWayHelp: t`Someone who answers “I’m going” to a visit reminder has this long to clear a plate or confirm a check. After that, everyone is reminded again.`,
    backupIntervalHelp: t`How often each printer’s configuration files are checked for changes. A printer is also checked whenever it connects.`,
    backupKeepHelp: t`A new version is kept only when a file changes. Older ones are deleted at the next backup.`,
  };
}
