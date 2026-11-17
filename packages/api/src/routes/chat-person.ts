import type { AccountRepository, ChannelLink, ChannelRepository } from '@plastic-barrel/db';
import type { FastifyReply } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';

/** The chat a channel route is about: its channel and its address there. */
export const ChatParams = Type.Object({
  channel: Type.String({ pattern: '^[a-z][a-z0-9-]{0,31}$' }),
  address: Type.String({ minLength: 1, maxLength: 200 }),
});

/** The person's own id in a channel, as a link of a private chat records it (Google spec 6.3). */
export const Actor = Type.String({
  minLength: 1,
  maxLength: 200,
  description:
    'The person’s own id in the channel: the Telegram user id, or `users/{id}` in Google Chat.',
});

/**
 * Who pressed, for a route that acts for one person. In a group chat the extension names the
 * presser, and the core finds them through their own private chat in the same channel.
 */
export const ActorQuery = Type.Object({
  actor: Type.Optional(
    Type.String({
      minLength: 1,
      maxLength: 200,
      description:
        'Who pressed, by their own id in the channel (Google spec 6.3): the route then acts for the person whose private chat in the channel records that id, and the chat at the address may be a group. Left out, the chat at the address must be a linked private chat, and it acts for its person. 404 `link_not_found` when neither finds a person.',
    }),
  ),
});

/**
 * The person a request from a chat acts for. With `actor`, the chat at the address must be linked
 * (a group, most often), and the person is the one whose private chat in the same channel records
 * that id. Without it, the chat at the address must be a private chat, and it is its person's. A
 * group alone is never one person: acting as whoever linked it would answer for someone who did
 * not. Null when nobody fits.
 */
export async function chatPerson(
  channels: ChannelRepository,
  params: { channel: string; address: string },
  actor: string | undefined,
): Promise<ChannelLink | null> {
  const chat = await channels.getLink(params.channel, params.address);
  if (chat === null) return null;
  if (actor === undefined) return chat.chatKind === 'private' ? chat : null;
  return channels.linkByActor(params.channel, actor);
}

/** The refusal when no person fits, for the routes that send it themselves. */
export const LINK_NOT_FOUND = fail(
  'link_not_found',
  'No linked private chat is that person’s, or no chat is linked at that address',
);

/**
 * The user a request from a chat acts for (see `chatPerson`), who must hold `permission` when one
 * is given; otherwise the refusal is sent (404 `link_not_found`, 403 `missing_permission`) and the
 * answer is null.
 */
export async function linkedChatUser(
  deps: { channels: ChannelRepository; accounts: AccountRepository },
  params: { channel: string; address: string },
  reply: FastifyReply,
  permission: string | null,
  actor?: string,
): Promise<{ userId: string; username: string; permissions: string[] } | null> {
  const link = await chatPerson(deps.channels, params, actor);
  const user = link === null ? null : await deps.accounts.getUser(link.userId);
  if (user === null) {
    await reply.code(404).send(LINK_NOT_FOUND);
    return null;
  }
  if (permission !== null && !user.permissions.includes(permission)) {
    await reply.code(403).send(fail('missing_permission', `The chat’s user lacks ${permission}`));
    return null;
  }
  return { userId: user.id, username: user.username, permissions: user.permissions };
}
