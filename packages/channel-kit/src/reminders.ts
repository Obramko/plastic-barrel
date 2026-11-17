import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { Answer } from './controls.ts';
import { type ChannelLink, pressParams } from './links.ts';
import { text } from './messages.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;

/** Callback data of the "I'm going" button under a reminder (spec 4.8.6a). */
export const GOING = 'on_my_way';
/** Callback data of the "Not going" button the person on the way gets. */
export const NOT_GOING = 'on_my_way_cancel';

/**
 * The callback data of a button of one location's reminder: the kind, a colon and the location id,
 * 47 and 53 bytes with a UUID, within Telegram's limit of 64. Buttons on messages from before
 * locations carry the kind alone; the core takes that for the only location.
 */
export function buttonData(kind: typeof GOING | typeof NOT_GOING, locationId: string): string {
  return `${kind}:${locationId}`;
}

/** Matches the callback data of both buttons; group 1 is `_cancel` for "Not going", group 2 the location. */
export const BUTTON_DATA = /^on_my_way(_cancel)?(?::(.+))?$/;

/** A button under a reminder: what it says and the data a press sends back. */
export interface ReminderButton {
  text: string;
  data: string;
}

/**
 * A press of "I'm going" (`going`) or "Not going" under a reminder, for the person who pressed,
 * at the location the button names (none on buttons from before locations: the core takes that
 * for the only location). Resolves to whether it went through and what to tell them.
 */
export async function pressOnMyWay(
  client: Client,
  channel: string,
  chat: ChannelLink,
  sender: ChannelLink,
  going: boolean,
  locationId: string | undefined,
  onError?: (error: unknown) => void,
): Promise<{ ok: boolean; notice: string }> {
  const texts = text(sender.language);
  const by = pressParams(channel, chat, sender, {});
  const query = { ...by.query, ...(locationId === undefined ? {} : { locationId }) };
  const path = by.path;
  let result: Answer;
  try {
    const { response, error } = going
      ? await client.POST('/api/channel-links/{channel}/{address}/on-my-way', {
          params: { path, query },
        })
      : await client.DELETE('/api/channel-links/{channel}/{address}/on-my-way', {
          params: { path, query },
        });
    result = { ok: response.ok, status: response.status, code: error?.code };
  } catch (error) {
    // plastic-barrel cannot be reached; the person still gets an answer, not a spinner.
    onError?.(error);
    result = { ok: false, status: 0, code: undefined };
  }
  return { ok: result.ok, notice: onMyWayNotice(texts, going, result) };
}

/** What the bot says to a press of "I'm going" or "Not going", by how the core answered. */
function onMyWayNotice(texts: ReturnType<typeof text>, going: boolean, result: Answer): string {
  if (result.ok) return going ? texts.goingAnswer : texts.notGoingAnswer;
  if (result.status === 403) return texts.cannotOperate;
  if (result.code === 'link_not_found') return texts.notLinked;
  if (result.code === 'not_on_my_way') return texts.notOnYourWay;
  if (result.code === 'no_visit_planned') return texts.noVisit;
  if (result.code === 'location_required') return texts.locationRequired;
  if (result.code === 'location_not_found') return texts.locationGone;
  return texts.apiDown;
}
