import {
  type ChannelLink,
  LinkCache as ChannelLinkCache,
  pressParams as channelPressParams,
} from '@plastic-barrel/channel-kit';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';

type Client = ReturnType<typeof createPlasticBarrelClient>;

/** A linked Telegram chat; its `actor` is the Telegram user id of a private chat's person. */
export type TelegramLink = ChannelLink;

/** The linked Telegram chats, cached for `ttlMs` (see the channel kit's `LinkCache`). */
export class LinkCache extends ChannelLinkCache {
  constructor(client: Client, ttlMs: number) {
    super(client, ttlMs, 'telegram');
  }
}

/** `pressParams` of the channel kit for Telegram. */
export function pressParams<P extends object>(
  chat: TelegramLink,
  sender: TelegramLink,
  path: P,
): ReturnType<typeof channelPressParams<P>> {
  return channelPressParams('telegram', chat, sender, path);
}
