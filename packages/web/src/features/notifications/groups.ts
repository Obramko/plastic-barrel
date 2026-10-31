import type { Notification } from '../../app/api.ts';
import type { DayKey } from '../../app/dates.ts';

/**
 * One line of the list: a notification and its repeats of the same kind and reason for the same
 * printer.
 */
export interface NotificationGroup {
  key: string;
  /** The newest of the group; the line shows it. */
  latest: Notification;
  /** Every notification in the group, newest first. */
  ids: string[];
  count: number;
  /** Whether any of them is still unread. */
  unread: boolean;
}

export interface NotificationDay {
  day: DayKey;
  rows: NotificationGroup[];
}

/**
 * What makes two notifications repeats: the same printer (a deleted one told apart by its name), the
 * same kind and the same reason. The line says why ("Needs a check after an emergency stop"), so only
 * the same reason collapses. A closed notification never collapses into an open one, nor into one
 * closed for another reason: the line says how it closed.
 */
function repeatKey(item: Notification): string {
  // Each hold notification says something of its own, so none of them collapse into another.
  if (item.hold !== null) return `hold:${item.id}`;
  // So does a bed warning: its numbers differ from one measurement to the next.
  if (item.bed !== null) return `bed:${item.id}`;
  const closed = item.closedAt === null ? 'open' : `closed:${item.closedReason ?? ''}`;
  return `${item.printerId ?? `name:${item.printerName}`}|${item.kind}|${item.reason ?? ''}|${closed}`;
}

/** Adds `item` to its group in `groups`, or starts a group and appends it to `rows`. */
function collect(
  groups: Map<string, NotificationGroup>,
  rows: NotificationGroup[],
  key: string,
  item: Notification,
): void {
  const group = groups.get(key);
  if (group === undefined) {
    const created = { key, latest: item, ids: [item.id], count: 1, unread: item.readAt === null };
    groups.set(key, created);
    rows.push(created);
  } else {
    group.ids.push(item.id);
    group.count += 1;
    group.unread ||= item.readAt === null;
  }
}

/**
 * Notifications by day, newest day first, as the server sorts them. Within a day, repeats of one kind
 * and reason for one printer collapse into the line of the newest ("Mittens · print failed ×3").
 */
export function groupByDay(list: Notification[], dayOf: (at: Date) => DayKey): NotificationDay[] {
  const days: NotificationDay[] = [];
  const groups = new Map<string, NotificationGroup>();
  for (const item of list) {
    const day = dayOf(new Date(item.createdAt));
    let current = days.at(-1);
    if (current?.day !== day) {
      current = { day, rows: [] };
      days.push(current);
    }
    collect(groups, current.rows, `${day}|${repeatKey(item)}`, item);
  }
  return days;
}

/**
 * Notifications in one block, newest first, with repeats collapsed whatever day they fall on: the
 * new ones, which are listed together however old they are.
 */
export function groupRepeats(list: Notification[]): NotificationGroup[] {
  const rows: NotificationGroup[] = [];
  const groups = new Map<string, NotificationGroup>();
  for (const item of list) collect(groups, rows, repeatKey(item), item);
  return rows;
}
