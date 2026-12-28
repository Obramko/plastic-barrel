import { SERVICE_SETTING_KEYS } from '../../app/ownSettings.ts';

/*
 * The settings each tab of the farm settings page saves. They sit apart from the tabs, so the page
 * can keep them off its General form without loading the tabs before they are opened.
 */

/** The settings that keep space free on printers (M2b spec 3.4). */
export const PRINTER_SPACE_KEYS = [
  'printerKeepFreeMiB',
  'printerKeepFreePct',
  'printerDeleteOthersFiles',
] as const;

/** The settings on the Personalisation tab: how the app looks, for the farm and for each person. */
export const PERSONALISATION_KEYS = [
  'displayStyleComputer',
  'displayPlacesComputer',
  'displayStylePhone',
  'displayPlacesPhone',
  'attentionGroupOrder',
  'animations',
  'tabBadge',
  'searchResults',
  'walkButtonsComputer',
  'walkButtonsPhone',
  'walkIntervalS',
  'walkLightAhead',
] as const;

/** The settings on the Scheduler tab; the General form leaves them alone. */
export const SCHEDULER_TAB_KEYS = [
  'schedulerMode',
  'groupPick',
  'dropInMin',
  'fullSpoolG',
  'spoolChangeMaxS',
  'runoutIdleMaxMin',
  'visitToleranceMin',
  'visitIntervalMin',
  'visitIdleAllowance',
  'onMyWayTimeoutMin',
  'chooseTogetherMin',
  'clearMinS',
  'clearMaxS',
  'coolingMin',
  'preheatMin',
  'startMeshMin',
] as const;

/** The settings of External services > Google; the farm's public address stays on General. */
export const GOOGLE_SETTING_KEYS = ['googleClientId', 'googleNewUsers', 'googleDomains'] as const;

/** The settings of External services > AI: how many questions and smart commands people may give. */
export const QUESTION_LIMIT_KEYS = [
  'questionsPerPersonHour',
  'questionsPerFarmDay',
  'smartCommandsPerFarmDay',
] as const;

/** The settings of External services > AI: what more a question may send. */
export const QUESTION_CONSENT_KEYS = ['questionsSendLog', 'questionsAllowPhotos'] as const;

/** The settings of External services > AI: how commands in the bot are understood. */
export const COMMAND_SETTING_KEYS = ['commandsMode'] as const;

/** The settings of the Maintenance tab besides the bed level check. */
export const FARM_MAINTENANCE_KEYS = [
  'screwsToleranceMm',
  'coldPullHotC',
  'coldPullColdC',
  'manualReminderMin',
] as const;

/** The settings of the Power tab; the General form leaves them alone. */
export const POWER_TAB_KEYS = ['startCost'] as const;

/** The settings of the Files tab; the General form leaves them alone. */
export const FILES_TAB_KEYS = [
  'printerPathTemplate',
  'printerPathPrefix',
  'sharedFolderName',
  'oneOffKeepDays',
  'oneOffFolderName',
  'plateAutoVersion',
  'plateNameModel',
  'plateNameProfile',
  'plateNameNozzle',
  'plateNameNozzleType',
  'plateNameFilament',
  'filesAutoDistribute',
  'printerUploadConcurrency',
  ...PRINTER_SPACE_KEYS,
  ...SERVICE_SETTING_KEYS,
  'gcodeMaxMiB',
  'projectMaxMiB',
  'fileBackendGcode',
  'fileBackendImage',
  'fileBackendConfig',
  'fileReserveMiB',
  'gcodeCompress',
  'gcodeCompressLevel',
  'versionFilesCleanup',
  'versionFilesKeep',
  'versionFilesKeepDays',
  'configBackupIntervalH',
  'configBackupKeepVersions',
  'fillComputeAt',
] as const;
