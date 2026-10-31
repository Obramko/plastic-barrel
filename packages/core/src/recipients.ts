import type { Announcement } from './scheduler/model.ts';

/** Who may receive an announcement, worked out by the caller for the window it is about. */
export interface RecipientContext {
  /** The people on shift during the window. */
  onShift: string[];
  /** Everyone who works at the location (H27). */
  atLocation: string[];
  admins: string[];
}

/**
 * The people an announcement of a block or a clearing hold goes to (scheduler spec 5.8): nobody,
 * the people on shift, everyone at the location, the admins, or people picked by hand. The group
 * chats are `announcement.groupChats`, apart from this list.
 */
export function recipientsOf(announcement: Announcement, context: RecipientContext): string[] {
  const { recipients } = announcement;
  if (typeof recipients === 'object') return [...new Set(recipients.userIds)];
  switch (recipients) {
    case 'nobody':
      return [];
    case 'on_shift':
      return [...new Set(context.onShift)];
    case 'location':
      return [...new Set(context.atLocation)];
    case 'admins':
      return [...new Set(context.admins)];
  }
}

/** Whether an announcement reaches nobody at all, so no notification is stored for it. */
export function announcesNothing(announcement: Announcement): boolean {
  return announcement.recipients === 'nobody' && !announcement.groupChats;
}
