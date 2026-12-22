import { notificationDelivery } from '@plastic-barrel/core';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { isDanger, keepsDayThread, wantsReply } from './day-thread.ts';
import type { FarmEvent } from './events-client.ts';
import type { ChannelLink } from './links.ts';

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
  if (notificationDelivery(link.routing, event) === 'off') return false;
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

/** Reads the name of a location by its id; null when the farm has no such location. */
export type LocationName = (locationId: string) => Promise<string | null>;

/** How long danger waits for the name of its location before it goes out without one. */
const NAME_WAIT_MS = 3_000;

export function locationNameOf(client: ReturnType<typeof createPlasticBarrelClient>): LocationName {
  return async (locationId) => {
    const { data } = await client.GET('/api/locations', {
      signal: AbortSignal.timeout(NAME_WAIT_MS),
    });
    return data?.find((location) => location.id === locationId)?.name ?? null;
  };
}

/**
 * The location to name in front of danger for a group that follows another one, which gets it only
 * because no group at that location would hear (group chat location spec 3); null for every other
 * chat and notification. A name that cannot be read is left out: danger goes out all the same.
 */
export async function otherPlace(
  link: ChannelLink,
  event: FarmEvent,
  nameOf: LocationName | undefined,
): Promise<string | null> {
  if (link.chatKind !== 'group' || !isDanger(event) || followsLocationOf(link, event)) return null;
  const [locationId] = event.locationIds ?? [];
  if (locationId === undefined || nameOf === undefined) return null;
  return nameOf(locationId).catch(() => null);
}

/** "Workshop: Mittens: …": a line of danger at another location; the line itself without one. */
export function atPlace(place: string | null | undefined, line: string): string {
  return place == null ? line : `${place}: ${line}`;
}
