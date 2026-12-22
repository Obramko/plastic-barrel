import { type Delivery as ChatDelivery, chatDelivery, routeOf } from '@plastic-barrel/core';
import { isDanger, keepsDayThread, wantsReply } from './day-thread.ts';
import type { FarmEvent } from './events-client.ts';
import type { ChannelLink } from './links.ts';

/**
 * How the chat takes a notification by its routing (release spec 5.2): off, silent or with a sound.
 * One whose raiser picked the people goes as raised. A shelf with sound keeps a quiet route quiet,
 * as the dispatcher's message about a printer offline while idle.
 */
export function deliveryFor(link: ChannelLink, event: FarmEvent): ChatDelivery {
  const route = routeOf(event.kind, event.reason ?? null, { printing: event.shelf === 'now' });
  if (route.ownAudience) return 'ring';
  const rings = !(event.shelf === 'dispatcher' && !route.ring);
  return chatDelivery(link.routing, { kind: event.kind, shelf: event.shelf ?? null }, rings);
}

/**
 * Whether the group's location covers the notification (group chat location spec 2): the group
 * follows none, the notification is about the whole farm, or it is about the group's location.
 */
export function followsLocationOf(link: ChannelLink, event: FarmEvent): boolean {
  const own = link.settings?.locationId ?? null;
  const about = event.locationIds ?? [];
  return own === null || about.length === 0 || about.includes(own);
}

/** Whether the group's switch, routing and day thread let it hear of the notification at all. */
function hears(link: ChannelLink, event: FarmEvent): boolean {
  if (!link.notify || !link.permissions.includes('notifications.view')) return false;
  if (deliveryFor(link, event) === 'off') return false;
  if (!keepsDayThread(link)) return true;
  return (
    (isDanger(event) && wantsReply(link, 'danger')) || wantsReply(link, 'printer_notifications')
  );
}

/**
 * Whether a notification must not go unheard for want of a group at its location (group chat
 * location spec 3): danger to the hardware, and a print block its author sent to the group chats.
 */
function needsGroup(event: FarmEvent): boolean {
  return isDanger(event) || event.kind.startsWith('print_block_');
}

/**
 * The group chats among `links` that a notification is for, by their location: those that follow it,
 * or every one when it needs a group and none of those would hear of it. `own` says which of the two
 * it was. Each group's routing, quiet hours and day thread decide after this.
 */
export function groupsFor(
  event: FarmEvent,
  links: readonly ChannelLink[],
): { groups: ChannelLink[]; own: boolean } {
  if (event.toGroupChats === false) return { groups: [], own: true };
  const groups = links.filter((link) => link.chatKind === 'group');
  const following = groups.filter((link) => followsLocationOf(link, event));
  if (!needsGroup(event) || following.some((link) => hears(link, event))) {
    return { groups: following, own: true };
  }
  return { groups, own: false };
}
