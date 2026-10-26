import { createHash, randomInt } from 'node:crypto';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { type Clock, effectiveSettings, LANGUAGES, type Language } from '@plastic-barrel/core';
import type { AccountRepository, ChannelRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { DateTime, ErrorBody } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';

const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const CODE_LENGTH = 8;
const CODE_MINUTES = 10;

const Channel = Type.String({ pattern: '^[a-z][a-z0-9-]{0,31}$' });
const Address = Type.String({ minLength: 1, maxLength: 200 });
const ChatKind = Type.Union([Type.Literal('private'), Type.Literal('group')], {
  description: '`private` for a chat with one person, `group` for anything else.',
});
const Link = Type.Object({
  channel: Type.String(),
  address: Type.String(),
  userId: Type.String(),
  username: Type.String(),
  locale: Type.Union([Type.String(), Type.Null()]),
  chatKind: ChatKind,
  createdAt: DateTime,
});
const LinkLanguage = Type.Unsafe<Language>({
  type: 'string',
  enum: [...LANGUAGES],
  description:
    'The language to write to the chat in (spec 4.8.4a): a private chat gets its user’s ' +
    'effective language, a group the farm language.',
});

function newCode(): string {
  return Array.from({ length: CODE_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
}

function hashCode(code: string): string {
  return createHash('sha256').update(code.trim().toUpperCase()).digest('hex');
}

/**
 * Links chats of any messaging channel to users (spec 4.8.4). Users ask for a code; a channel
 * extension holding `channels.link` redeems it for a chat address and later lists the links with
 * each user's current permissions.
 */
export function channelRoutes(
  app: FastifyInstance,
  deps: {
    channels: ChannelRepository;
    accounts: AccountRepository;
    settings: SettingsService;
    clock: Clock;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['channels'];
  const extension = { permission: 'channels.link' as const };
  const signedIn = { permission: 'authenticated' as const };

  api.post(
    '/api/channel-links/codes',
    {
      config: signedIn,
      schema: {
        tags,
        body: Type.Object({ channel: Channel }),
        response: {
          201: Type.Object({ code: Type.String(), expiresAt: DateTime }),
          403: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      // A linked chat gets its user's full permissions, while a token may carry only a few of them.
      // Codes therefore come from a signed-in browser session only (spec 4.8.4, 6.4).
      if (request.principal?.via !== 'session') {
        return reply
          .code(403)
          .send(fail('session_required', 'Create link codes from a signed-in session'));
      }
      const code = newCode();
      const expiresAt = new Date(deps.clock.now().getTime() + CODE_MINUTES * 60_000);
      await deps.channels.createCode(
        request.principal?.userId ?? '',
        request.body.channel,
        hashCode(code),
        expiresAt,
      );
      return reply.code(201).send({ code, expiresAt });
    },
  );

  api.post(
    '/api/channel-links/redeem',
    {
      config: extension,
      schema: {
        tags,
        body: Type.Object({
          channel: Channel,
          address: Address,
          code: Type.String({ minLength: 1, maxLength: 64 }),
          locale: Type.Optional(Type.String({ maxLength: 16 })),
          chatKind: Type.Optional(ChatKind),
        }),
        response: {
          200: Type.Object({ userId: Type.String(), username: Type.String() }),
          400: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const { channel, address, code, locale, chatKind } = request.body;
      const linked = await deps.channels.redeemCode(
        hashCode(code),
        channel,
        address,
        deps.clock.now(),
        { locale: locale ?? null, ...(chatKind === undefined ? {} : { chatKind }) },
      );
      const user = linked === null ? null : await deps.accounts.getUser(linked.userId);
      if (user === null) {
        return reply.code(400).send(fail('invalid_link_code', 'Unknown, used or expired code'));
      }
      return { userId: user.id, username: user.username };
    },
  );

  api.get(
    '/api/channel-links',
    {
      config: extension,
      schema: {
        tags,
        querystring: Type.Object({ channel: Channel }),
        response: {
          200: Type.Array(
            Type.Intersect([
              Link,
              Type.Object({ permissions: Type.Array(Type.String()), language: LinkLanguage }),
            ]),
          ),
        },
      },
    },
    async (request) => {
      const links = await deps.channels.listLinks(request.query.channel);
      const farmLanguage = effectiveSettings(await deps.settings.farm(), {}).language;
      return Promise.all(
        links.map(async (link) => ({
          ...link,
          permissions: (await deps.accounts.getUser(link.userId))?.permissions ?? [],
          language:
            link.chatKind === 'group'
              ? farmLanguage
              : (await deps.settings.effective(link.userId)).language,
        })),
      );
    },
  );

  api.delete(
    '/api/channel-links/:channel/:address',
    {
      config: extension,
      schema: {
        tags,
        params: Type.Object({ channel: Channel, address: Address }),
        response: { 204: Type.Null() },
      },
    },
    async (request, reply) => {
      await deps.channels.deleteLink(request.params.channel, request.params.address);
      return reply.code(204).send(null);
    },
  );

  api.get(
    '/api/channel-links/mine',
    { config: signedIn, schema: { tags, response: { 200: Type.Array(Link) } } },
    async (request) => deps.channels.listLinksForUser(request.principal?.userId ?? ''),
  );

  api.delete(
    '/api/channel-links/mine/:channel/:address',
    {
      config: signedIn,
      schema: {
        tags,
        params: Type.Object({ channel: Channel, address: Address }),
        response: { 204: Type.Null() },
      },
    },
    async (request, reply) => {
      await deps.channels.deleteLinkForUser(
        request.principal?.userId ?? '',
        request.params.channel,
        request.params.address,
      );
      return reply.code(204).send(null);
    },
  );
}
