/** The sections of the notification settings page, in the order of its list. */
export const NOTIFICATION_SECTIONS = [
  'channels',
  'what-and-when',
  'groups',
  'defaults',
  'general',
] as const;

export type NotificationSection = (typeof NOTIFICATION_SECTIONS)[number];

/** The sections only an administrator sees. */
export const FARM_SECTIONS: readonly NotificationSection[] = ['groups', 'defaults', 'general'];

export interface NotificationSettingsSearch {
  section?: NotificationSection;
}

/** Keeps `section` only when it names a section, so a link can open one. */
export function notificationSettingsSearch(
  search: Record<string, unknown>,
): NotificationSettingsSearch {
  const section = NOTIFICATION_SECTIONS.find((name) => name === search.section);
  return section === undefined ? {} : { section };
}

/** The farm's notification timings, kept on Farm > General of this page (release spec 5.6). */
export const NOTIFICATION_GENERAL_KEYS = [
  'offlineNotifyMin',
  'notificationGroupS',
  'closedMessages',
  'deliveryLogDays',
  'shiftEndAskLeadMin',
  'visitNoticeDelayMin',
  'spoolRunoutNotice',
  'spoolRunoutAway',
  'visitCallGatherMin',
  'visitNextNearMin',
  'visitCallTurnMin',
  'freePrintersNoticeMin',
] as const;
