import { createHash, randomBytes, randomInt } from 'node:crypto';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  CHAT_CHANNELS,
  type ChatChannel,
  CLOSED_MESSAGES,
  type Clock,
  type ClosedMessages,
  DEFAULT_QUIET_MODES,
  effectiveSettings,
  groupRouting,
  LANGUAGES,
  type Language,
  personRouting,
  type QuietWindow,
  REPORT_KINDS,
  weekIsValid,
} from '@plastic-barrel/core';
import type {
  AccountRepository,
  BotReportOutcome,
  ChannelRepository,
  LocationRepository,
  StoredQuietHours,
} from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import Type from 'typebox';
import type { Principal } from '../auth/plugin.ts';
import { fail } from '../errors.ts';
import { type LinkQuietValue, linkQuiet, type QuietHoursService } from '../quiet-hours.ts';
import { DateTime, ErrorBody } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';
import { Actor, LINK_NOT_FOUND } from './chat-person.ts';
import {
  ChatRouting,
  GroupChatSettings,
  GroupChatSettingsInput,
  type GroupChatSettingsValue,
  groupChatSettings,
  QuietModesBody,
} from './chat-settings.ts';

const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const CODE_LENGTH = 8;
const CODE_MINUTES = 10;
/** How long a link offer works (Google spec 6.2). */
const OFFER_MINUTES = 15;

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
  notify: Type.Boolean({
    description:
      'Whether new notifications, visit announcements and reminders go to the chat (Google spec 6.1). Off, the chat stays linked and its commands and buttons keep working.',
  }),
  title: Type.Union([Type.String(), Type.Null()], {
    description: 'The chat’s name as the channel reported it when it was linked; null when none.',
  }),
  actor: Type.Union([Type.String(), Type.Null()], {
    description:
      'The person’s own id in the channel, for a private chat (Google spec 6.3); null for a group and for a chat linked without it.',
  }),
});
const ChatTitle = Type.String({ minLength: 1, maxLength: 200 });
const OfferToken = Type.String({ minLength: 1, maxLength: 128 });
/** Letters, digits, `_`, `.` and `-`: safe in a URL path without escaping, as bot usernames are. */
const BotUsername = Type.String({
  pattern: '^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$',
  description: 'The bot’s username on the channel, without `@`, for example `cat_bot`.',
});
/**
 * Stricter username rules for channels that have them; any other channel gets `BotUsername` only.
 * A Telegram username starts with a letter and has only letters, digits and `_`.
 */
const CHANNEL_BOT_USERNAMES: Record<string, { pattern: RegExp; rule: string }> = {
  telegram: {
    pattern: /^[A-Za-z][A-Za-z0-9_]{3,31}$/,
    rule: 'A Telegram username has 4 to 32 letters, digits and _ and starts with a letter',
  },
};

const PendingBot = Type.Object({
  username: BotUsername,
  reportedBy: Type.String({
    description: 'The API token’s name, or the user’s name when reported from a signed-in session.',
  }),
  reportedAt: DateTime,
});
const LinkGroupS = Type.Integer({
  description:
    'How long this chat collects notifications into one message, in seconds: the linked user’s ' +
    'effective `notificationGroupS` in a private chat, the farm’s in a group chat.',
});
const LinkClosedMessages = Type.Unsafe<ClosedMessages>({
  type: 'string',
  enum: [...CLOSED_MESSAGES],
  description:
    'What to do with a message about a state that has ended: `leave` it as it is, `mark` it ' +
    'closed and remove its buttons, or `remove`: take the closed line out, delete the message ' +
    'once nothing in it is open, and delete a message with nothing to close a day after it was ' +
    'sent. The linked user’s effective `closedMessages` in a private chat, the farm’s in a group ' +
    'chat.',
});
const LinkLanguage = Type.Unsafe<Language>({
  type: 'string',
  enum: [...LANGUAGES],
  description:
    'The language to write to the chat in (spec 4.8.4a): a private chat gets its user’s ' +
    'effective language, a group the farm language.',
});

/** How far ahead a link lists its quiet stretches; a channel re-reads its links far more often. */
const QUIET_AHEAD_MS = 48 * 3_600_000;
const LinkQuiet = Type.Object(
  {
    stretches: Type.Array(Type.Object({ from: DateTime, to: DateTime }), {
      description:
        'The quiet stretches of the chat that reach into the next 48 hours (spec 4.8.3a, release spec 5.5): its person’s, or the group’s own.',
    }),
    dangerRings: Type.Boolean({
      description: 'Whether danger to the hardware still rings during those stretches.',
    }),
    modes: QuietModesBody,
    reports: Type.Array(
      Type.Object({
        kind: Type.Union([Type.Literal('evening'), Type.Literal('morning')]),
        at: DateTime,
        from: DateTime,
        to: DateTime,
      }),
      {
        description:
          'The reports the chat gets, due from two hours ago to 48 hours ahead: the evening report at the start (`from`) of a quiet window, the morning report at its end (`to`). A channel sends one through `POST /api/channel-links/{channel}/{address}/reports`.',
      },
    ),
  },
  { description: 'Quiet hours of the chat: of its person, or of the group.' },
);

/**
 * The quiet hours of a chat as its channel needs them: a group's own, else its person's, with the
 * reports switched on for the chat's channel.
 */
export function chatQuiet(
  link: { channel: string; chatKind: string },
  group: GroupChatSettingsValue | null,
  person: { hours: StoredQuietHours; zone: string } | undefined,
  farmZone: string,
  now: Date,
): LinkQuietValue {
  if (group !== null) {
    const kinds = REPORT_KINDS.filter((kind) => group.quiet[kind]);
    const hours = { ...group.quiet, weekly: group.quiet.weekly as QuietWindow[], until: null };
    return linkQuiet(hours, kinds, farmZone, now, QUIET_AHEAD_MS);
  }
  if (person === undefined) return linkQuiet(NO_QUIET, [], farmZone, now, QUIET_AHEAD_MS);
  const channel = link.channel as ChatChannel;
  const kinds = REPORT_KINDS.filter((kind) => person.hours.reports[kind].includes(channel));
  return linkQuiet(person.hours, kinds, person.zone, now, QUIET_AHEAD_MS);
}

const NO_QUIET = { weekly: [], until: null, dangerRings: true, modes: { ...DEFAULT_QUIET_MODES } };

/**
 * Whether the principal may change a linked chat: its own person from a signed-in session (for a
 * group, whoever linked it), or anyone with `settings.manage`.
 */
function mayChange(principal: Principal | null, link: { userId: string }): boolean {
  if (principal === null) return false;
  if (principal.permissions.has('settings.manage')) return true;
  return principal.via === 'session' && principal.userId === link.userId;
}

function newCode(): string {
  return Array.from({ length: CODE_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
}

function hashCode(code: string): string {
  return createHash('sha256').update(code.trim().toUpperCase()).digest('hex');
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * Links chats of any messaging channel to users (spec 4.8.4). Users ask for a code; a channel
 * extension holding `channels.link` redeems it for a chat address and later lists the links with
 * each user's current permissions. The extension also reports its bot account, so the web can link
 * people straight to the bot; a later, different account waits for an admin (spec 4.8.4b).
 */
export function channelRoutes(
  app: FastifyInstance,
  deps: {
    channels: ChannelRepository;
    accounts: AccountRepository;
    settings: SettingsService;
    clock: Clock;
    quiet: QuietHoursService;
    locations: Pick<LocationRepository, 'get'>;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['channels'];
  const extension = { permission: 'channels.link' as const };
  const signedIn = { permission: 'authenticated' as const };
  const manage = { permission: 'settings.manage' as const };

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
          actor: Type.Optional(Actor),
          title: Type.Optional(ChatTitle),
        }),
        response: {
          200: Type.Object({ userId: Type.String(), username: Type.String() }),
          400: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const { channel, address, code, locale, chatKind, actor, title } = request.body;
      const linked = await deps.channels.redeemCode(
        hashCode(code),
        channel,
        address,
        deps.clock.now(),
        {
          locale: locale ?? null,
          actor: actor ?? null,
          title: title ?? null,
          ...(chatKind === undefined ? {} : { chatKind }),
        },
      );
      const user = linked === null ? null : await deps.accounts.getUser(linked.userId);
      if (user === null) {
        return reply.code(400).send(fail('invalid_link_code', 'Unknown, used or expired code'));
      }
      return { userId: user.id, username: user.username };
    },
  );

  api.post(
    '/api/channel-links/offers',
    {
      config: extension,
      schema: {
        tags,
        description:
          'A channel extension offers to link a chat it does not know (Google spec 6.2): it shows a button that opens `{publicUrl}/connect/{token}`, where a signed-in person accepts. The token works once, for 15 minutes; the farm keeps only its hash. `actor` is the id in the channel of the person who asked, kept on the link of a private chat.',
        body: Type.Object({
          channel: Channel,
          address: Address,
          chatKind: Type.Optional(ChatKind),
          title: Type.Optional(ChatTitle),
          actor: Type.Optional(Actor),
        }),
        response: { 201: Type.Object({ token: Type.String(), expiresAt: DateTime }) },
      },
    },
    async (request, reply) => {
      const token = randomBytes(24).toString('base64url');
      const now = deps.clock.now();
      const expiresAt = new Date(now.getTime() + OFFER_MINUTES * 60_000);
      const { channel, address, chatKind, title, actor } = request.body;
      await deps.channels.createOffer(
        {
          tokenHash: hashToken(token),
          channel,
          address,
          chatKind: chatKind ?? 'private',
          title: title ?? null,
          actor: actor ?? null,
          expiresAt,
        },
        now,
      );
      return reply.code(201).send({ token, expiresAt });
    },
  );

  const NO_OFFER = fail('invalid_link_offer', 'Unknown, used or expired link offer');
  const SESSION_ONLY = fail('session_required', 'Accept link offers from a signed-in session');

  api.get(
    '/api/channel-links/offers/:token',
    {
      config: signedIn,
      schema: {
        tags,
        description:
          'What a link offer would link, for the page that asks whether to accept it. Only from a signed-in session. 400 `invalid_link_offer` for an unknown, used or expired offer.',
        params: Type.Object({ token: OfferToken }),
        response: {
          200: Type.Object({
            channel: Type.String(),
            chatKind: ChatKind,
            title: Type.Union([Type.String(), Type.Null()]),
            expiresAt: DateTime,
          }),
          400: ErrorBody,
          403: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      if (request.principal?.via !== 'session') return reply.code(403).send(SESSION_ONLY);
      const offer = await deps.channels.offer(hashToken(request.params.token), deps.clock.now());
      if (offer === null) return reply.code(400).send(NO_OFFER);
      return {
        channel: offer.channel,
        chatKind: offer.chatKind,
        title: offer.title,
        expiresAt: offer.expiresAt,
      };
    },
  );

  api.post(
    '/api/channel-links/offers/:token/accept',
    {
      config: signedIn,
      schema: {
        tags,
        description:
          'Links the offered chat to the signed-in person, exactly as a redeemed code would, and uses the offer up. The chat then gets that person’s permissions, so only a signed-in session may accept. 400 `invalid_link_offer` for an unknown, used or expired offer.',
        params: Type.Object({ token: OfferToken }),
        response: { 200: Link, 400: ErrorBody, 403: ErrorBody },
      },
    },
    async (request, reply) => {
      if (request.principal?.via !== 'session') return reply.code(403).send(SESSION_ONLY);
      const offer = await deps.channels.acceptOffer(
        hashToken(request.params.token),
        request.principal.userId,
        deps.clock.now(),
      );
      const link =
        offer === null ? null : await deps.channels.getLink(offer.channel, offer.address);
      if (link === null) return reply.code(400).send(NO_OFFER);
      return link;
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
              Type.Object({
                permissions: Type.Array(Type.String()),
                language: LinkLanguage,
                timeZone: Type.String({
                  description:
                    'The time zone to write times in, by the same rule as `language`: a private ' +
                    'chat gets its user’s effective time zone, a group the farm’s.',
                }),
                groupS: LinkGroupS,
                closedMessages: LinkClosedMessages,
                quiet: LinkQuiet,
                settings: Type.Union([GroupChatSettings, Type.Null()], {
                  description:
                    'The settings of a group chat with every default filled (Google spec 6.6, `GET /api/channel-links/{channel}/{address}/settings`); null for a private chat.',
                }),
                routing: ChatRouting,
              }),
            ]),
          ),
        },
      },
    },
    async (request) => {
      const links = await deps.channels.listLinks(request.query.channel);
      const farmValues = await deps.settings.farm();
      const farm = effectiveSettings(farmValues, {});
      const quiet = await deps.quiet.ahead(
        links.filter((link) => link.chatKind === 'private').map((link) => link.userId),
        QUIET_AHEAD_MS,
      );
      const now = deps.clock.now();
      return Promise.all(
        links.map(async (link) => {
          const group = link.chatKind === 'group' ? groupChatSettings(link.settings) : null;
          const mine = group === null ? await deps.settings.mine(link.userId) : {};
          const settings = group === null ? effectiveSettings(farmValues, mine) : farm;
          const channel = (CHAT_CHANNELS as readonly string[]).includes(link.channel)
            ? (link.channel as ChatChannel)
            : null;
          return {
            ...link,
            // A blocked person's private chat is not listed, so the roles count for the group chats only.
            permissions: await deps.accounts.rolePermissions(link.userId),
            language: settings.language,
            timeZone: settings.timeZone,
            groupS: settings.notificationGroupS,
            closedMessages: settings.closedMessages,
            quiet: chatQuiet(link, group, quiet.get(link.userId), settings.timeZone, now),
            settings: group,
            routing:
              group !== null
                ? groupRouting(group)
                : personRouting(channel ?? 'telegram', channel === null ? {} : farmValues, mine),
          };
        }),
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

  api.put(
    '/api/channel-links/:channel/bot',
    {
      config: extension,
      schema: {
        tags,
        description:
          'Reports the bot account the channel extension speaks as, for example the Telegram bot ' +
          'username from `getMe`; an extension reports it when it starts. The first report is ' +
          'stored. The same username again changes nothing. A different username is not used: ' +
          'it waits as a pending change until someone with `settings.manage` accepts it, so a ' +
          'token cannot move everyone’s links to another bot (spec 4.8.4b). Telegram usernames ' +
          'must also match `^[A-Za-z][A-Za-z0-9_]{3,31}$`.',
        params: Type.Object({ channel: Channel }),
        body: Type.Object({
          username: BotUsername,
          lastEventAt: Type.Optional(
            Type.String({
              format: 'date-time',
              description:
                'When the channel’s service last called the extension, such as Google’s last event to a Chat app (Google spec 6.5); only a newer time than the one stored is kept. An extension reports it at most once a minute.',
            }),
          ),
        }),
        response: {
          200: Type.Object({
            outcome: Type.Unsafe<BotReportOutcome>({
              type: 'string',
              enum: ['stored', 'unchanged', 'pending'],
              description:
                '`stored` for the first report, `unchanged` for the username already in use, ' +
                '`pending` when a different username now waits for an admin.',
            }),
          }),
          400: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const rule = CHANNEL_BOT_USERNAMES[request.params.channel];
      if (rule !== undefined && !rule.pattern.test(request.body.username)) {
        return reply.code(400).send({ error: rule.rule });
      }
      const principal = request.principal;
      const { username, lastEventAt } = request.body;
      const outcome = await deps.channels.reportBot(request.params.channel, {
        username,
        reportedBy: principal?.tokenName ?? principal?.username ?? '',
        reportedAt: deps.clock.now(),
        ...(lastEventAt === undefined ? {} : { lastEventAt: new Date(lastEventAt) }),
      });
      return { outcome };
    },
  );

  api.get(
    '/api/channel-links/:channel/bot',
    {
      config: signedIn,
      schema: {
        tags,
        description:
          'The bot account people link their chats to, so a client can link to the bot (for ' +
          'Telegram, `https://t.me/<username>?start=<code>`). Both fields are null until the ' +
          'channel extension has reported its bot. A pending change is not shown here.',
        params: Type.Object({ channel: Channel }),
        response: {
          200: Type.Object({
            username: Type.Union([BotUsername, Type.Null()]),
            reportedAt: Type.Union([DateTime, Type.Null()]),
            lastEventAt: Type.Union([DateTime, Type.Null()], {
              description:
                'When the channel’s service last called the extension, as it reported; null before any report of it.',
            }),
          }),
        },
      },
    },
    async (request) => {
      const bot = await deps.channels.bot(request.params.channel);
      return {
        username: bot?.username ?? null,
        reportedAt: bot?.reportedAt ?? null,
        lastEventAt: bot?.lastEventAt ?? null,
      };
    },
  );

  api.get(
    '/api/channel-links/:channel/bot/pending',
    {
      config: manage,
      schema: {
        tags,
        description:
          'A different bot username reported after the one in use, with who reported it and ' +
          'when; null when nothing waits.',
        params: Type.Object({ channel: Channel }),
        response: { 200: Type.Union([PendingBot, Type.Null()]) },
      },
    },
    async (request) => (await deps.channels.bot(request.params.channel))?.pending ?? null,
  );

  api.post(
    '/api/channel-links/:channel/bot/accept',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Makes the pending username the bot in use. `username` must be the pending one, so a ' +
          'change replaced after you looked is not accepted; otherwise the answer is 409.',
        params: Type.Object({ channel: Channel }),
        body: Type.Object({ username: BotUsername }),
        response: { 204: Type.Null(), 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const accepted = await deps.channels.acceptPendingBot(
        request.params.channel,
        request.body.username,
      );
      if (!accepted) {
        return reply.code(409).send({ error: `No pending bot username ${request.body.username}` });
      }
      return reply.code(204).send(null);
    },
  );

  api.delete(
    '/api/channel-links/:channel/bot/pending',
    {
      config: manage,
      schema: {
        tags,
        description: 'Drops the pending change and keeps the bot in use.',
        params: Type.Object({ channel: Channel }),
        response: { 204: Type.Null() },
      },
    },
    async (request, reply) => {
      await deps.channels.dismissPendingBot(request.params.channel);
      return reply.code(204).send(null);
    },
  );

  api.delete(
    '/api/channel-links/:channel/bot',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Forgets the bot and any pending change. Clients offer only the code to type until the ' +
          'extension reports again, and that next report is stored as the first.',
        params: Type.Object({ channel: Channel }),
        response: { 204: Type.Null() },
      },
    },
    async (request, reply) => {
      await deps.channels.deleteBot(request.params.channel);
      return reply.code(204).send(null);
    },
  );

  api.patch(
    '/api/channel-links/:channel/:address',
    {
      config: signedIn,
      schema: {
        tags,
        description:
          'Turns notifications to a linked chat on or off (Google spec 6.1). The chat’s own person may change it, which for a group chat is the person who linked it, and so may anyone with `settings.manage`; everyone else gets 403. 404 `link_not_found` for a chat that is not linked.',
        params: Type.Object({ channel: Channel, address: Address }),
        body: Type.Object({ notify: Type.Boolean() }),
        response: { 200: Link, 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { channel, address } = request.params;
      const link = await deps.channels.getLink(channel, address);
      if (link === null) {
        return reply.code(404).send(fail('link_not_found', 'No chat is linked at that address'));
      }
      if (!mayChange(request.principal, link)) {
        return reply
          .code(403)
          .send(fail('missing_permission', 'Only the chat’s person or settings.manage'));
      }
      await deps.channels.setNotify(channel, address, request.body.notify);
      return { ...link, notify: request.body.notify };
    },
  );

  /** The linked group chat at the address the principal may change, or the refusal sent. */
  async function changeableGroup(
    request: { params: { channel: string; address: string }; principal: Principal | null },
    reply: FastifyReply,
  ) {
    const link = await deps.channels.getLink(request.params.channel, request.params.address);
    if (link === null || link.chatKind !== 'group') {
      await reply.code(404).send(LINK_NOT_FOUND);
      return null;
    }
    if (!mayChange(request.principal, link)) {
      await reply
        .code(403)
        .send(fail('missing_permission', 'Only whoever linked the chat or settings.manage'));
      return null;
    }
    return link;
  }

  const settingsAccess =
    ' The person who linked the chat may read and change them from a signed-in session, and so may anyone with `settings.manage`; everyone else gets 403. 404 `link_not_found` for an address that is not a linked group chat.';

  api.get(
    '/api/channel-links/:channel/:address/settings',
    {
      config: signedIn,
      schema: {
        tags,
        description: `The settings of a linked group chat (Google spec 6.6 and 8.7), with every default filled.${settingsAccess}`,
        params: Type.Object({ channel: Channel, address: Address }),
        response: { 200: GroupChatSettings, 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const link = await changeableGroup(request, reply);
      if (link === null) return reply;
      return groupChatSettings(link.settings);
    },
  );

  api.put(
    '/api/channel-links/:channel/:address/settings',
    {
      config: signedIn,
      schema: {
        tags,
        description: `Replaces the settings of a linked group chat; a setting left out takes its default. The answer has every default filled. 400 \`invalid_quiet_week\` for two quiet windows on one weekday; 404 \`location_not_found\` for a location that does not exist.${settingsAccess}`,
        params: Type.Object({ channel: Channel, address: Address }),
        body: GroupChatSettingsInput,
        response: { 200: GroupChatSettings, 400: ErrorBody, 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const link = await changeableGroup(request, reply);
      if (link === null) return reply;
      const { locationId, quiet } = request.body;
      if (quiet !== undefined && !weekIsValid(quiet.weekly as QuietWindow[])) {
        return reply
          .code(400)
          .send(fail('invalid_quiet_week', 'At most one quiet window per weekday'));
      }
      if (typeof locationId === 'string' && (await deps.locations.get(locationId)) === null) {
        return reply.code(404).send(fail('location_not_found', 'No such location'));
      }
      await deps.channels.setSettings(link.channel, link.address, request.body);
      return groupChatSettings(request.body);
    },
  );

  api.get(
    '/api/channel-links/group-chats',
    {
      config: signedIn,
      schema: {
        tags,
        description:
          'How many group chats are linked to the farm, over every channel. A choice that tells ' +
          'only the group chats reaches nobody while there are none.',
        response: {
          200: Type.Object({ count: Type.Integer({ minimum: 0 }) }),
        },
      },
    },
    async () => ({ count: await deps.channels.groupChatCount() }),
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
