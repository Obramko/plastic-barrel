import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { Clock } from '@plastic-barrel/core';
import type { ChannelMessageRepository, ChannelRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { DateTime, ErrorBody } from '../schemas.ts';

/** How far back the editable messages reach when the extension does not say. */
const EDITABLE_MS = 48 * 3_600_000;

const ChannelParams = Type.Object({
  channel: Type.String({ pattern: '^[a-z][a-z0-9-]{0,31}$' }),
});

const Address = Type.String({ minLength: 1, maxLength: 200 });
const Ids = Type.Array(Type.String({ format: 'uuid' }), { maxItems: 500 });

const Shelf = Type.Union(
  [
    Type.Literal('now'),
    Type.Literal('visit'),
    Type.Literal('dispatcher'),
    Type.Literal('log'),
    Type.Literal('reply'),
  ],
  {
    description:
      'The shelf the message is on (notifications design section 4): `now`, `visit`, `dispatcher` or `log`, or `reply` for an answer to a command.',
  },
);

const State = Type.Union(
  [
    Type.Literal('planned'),
    Type.Literal('time_to_go'),
    Type.Literal('on_the_way'),
    Type.Literal('postponed'),
    Type.Literal('done'),
    Type.Literal('nobody_going'),
    Type.Literal('farewell'),
    Type.Null(),
  ],
  {
    description:
      'The state of a visit message, or `farewell` for the goodbye of notifications design 5.8; ' +
      'null for any other message.',
  },
);

const ChannelMessageSchema = Type.Object({
  id: Type.String(),
  channel: Type.String(),
  address: Type.String(),
  chatKind: Type.Union([Type.Literal('private'), Type.Literal('group')]),
  userId: Type.Union([Type.String(), Type.Null()], {
    description: 'The person of a private chat; null for a group.',
  }),
  shelf: Shelf,
  state: State,
  locationId: Type.Union([Type.String(), Type.Null()]),
  printerIds: Type.Array(Type.String()),
  notificationIds: Type.Array(Type.String()),
  proposalId: Type.Union([Type.String(), Type.Null()], {
    description: 'The proposal the message shows; null for any other message.',
  }),
  rang: Type.Boolean(),
  ref: Type.String({ description: 'The channel’s own id of the message.' }),
  sentAt: DateTime,
  editedAt: Type.Union([DateTime, Type.Null()]),
  removedAt: Type.Union([DateTime, Type.Null()]),
});

const ChannelPressSchema = Type.Object({
  id: Type.String(),
  channel: Type.String(),
  address: Type.String(),
  userId: Type.Union([Type.String(), Type.Null()]),
  messageId: Type.Union([Type.String(), Type.Null()], {
    description: 'The recorded message the button was on; null when it is not in the record.',
  }),
  action: Type.String(),
  at: DateTime,
});

const MessageBody = Type.Object({
  address: Address,
  shelf: Shelf,
  state: Type.Optional(State),
  locationId: Type.Optional(Type.Union([Type.String({ format: 'uuid' }), Type.Null()])),
  printerIds: Type.Optional(Ids),
  notificationIds: Type.Optional(Ids),
  proposalId: Type.Optional(
    Type.String({
      format: 'uuid',
      description: 'The proposal the message shows, to find the message again after a restart.',
    }),
  ),
  rang: Type.Boolean({ description: 'Whether the message was sent with sound.' }),
  ref: Type.String({
    minLength: 1,
    maxLength: 200,
    description: 'The channel’s own id of the message, to edit and delete it by.',
  }),
});

const ChangeBody = Type.Object({
  edited: Type.Optional(
    Type.Boolean({ description: 'The message was edited now; sets `editedAt`.' }),
  ),
  removed: Type.Optional(
    Type.Boolean({ description: 'The message was deleted from its chat now; sets `removedAt`.' }),
  ),
  state: Type.Optional(State),
  printerIds: Type.Optional(Ids),
  notificationIds: Type.Optional(Ids),
  rang: Type.Optional(Type.Boolean()),
});

const PressBody = Type.Object({
  address: Address,
  from: Type.Optional(
    Type.String({
      minLength: 1,
      maxLength: 200,
      description:
        'The private chat of the person who pressed, by which they are known; the chat itself when left out. `actor` is the newer way to name the person in a group.',
    }),
  ),
  actor: Type.Optional(
    Type.String({
      minLength: 1,
      maxLength: 200,
      description:
        'Who pressed, by their own id in the channel (Google spec 6.3); the person whose private chat in the channel records it. Wins over `from`.',
    }),
  ),
  ref: Type.Optional(
    Type.Union([Type.String({ minLength: 1, maxLength: 200 }), Type.Null()], {
      description: 'The channel’s own id of the message the button was on.',
    }),
  ),
  action: Type.String({
    minLength: 1,
    maxLength: 64,
    description: 'What the button does, such as `on_my_way`, `postpone`, `clear` or `decline`.',
  }),
});

/**
 * The record of what channels send and what people press in them (notifications design section
 * 10, plan R2). A channel extension reports each message it sends and edits and each press it
 * handles; after a restart it reads its recent messages back to edit them. The owner reads the
 * record of a period to measure the farm.
 */
export function channelRecordRoutes(
  app: FastifyInstance,
  deps: { channels: ChannelRepository; channelRecord: ChannelMessageRepository; clock: Clock },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['channels'];

  const linkOf = (channel: string, address: string) => deps.channels.getLink(channel, address);

  api.post(
    '/api/channel-links/:channel/messages',
    {
      config: { permission: 'channels.link' },
      schema: {
        tags,
        description:
          'A channel extension records a message it sent to a linked chat: the shelf, the state of a visit message, the printers and notifications it is about and whether it rang. The chat kind and its person come from the link. 404 `link_not_found` for a chat that is not linked.',
        params: ChannelParams,
        body: MessageBody,
        response: { 201: Type.Object({ message: ChannelMessageSchema }), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { channel } = request.params;
      const body = request.body;
      const link = await linkOf(channel, body.address);
      if (link === null) {
        return reply.code(404).send(fail('link_not_found', 'No chat is linked at that address'));
      }
      const message = await deps.channelRecord.add({
        channel,
        address: body.address,
        chatKind: link.chatKind,
        userId: link.chatKind === 'private' ? link.userId : null,
        shelf: body.shelf,
        state: body.state ?? null,
        locationId: body.locationId ?? null,
        printerIds: body.printerIds ?? [],
        notificationIds: body.notificationIds ?? [],
        proposalId: body.proposalId ?? null,
        rang: body.rang,
        ref: body.ref,
        sentAt: deps.clock.now(),
      });
      return reply.code(201).send({ message });
    },
  );

  api.patch(
    '/api/channel-links/:channel/messages/:id',
    {
      config: { permission: 'channels.link' },
      schema: {
        tags,
        description:
          'A channel extension records an edit or a deletion of a message it recorded: `edited` and `removed` set their time to now, and the other fields replace what the message is about. 404 `message_not_found` for a message of another channel or none.',
        params: Type.Object({
          channel: ChannelParams.properties.channel,
          id: Type.String({ format: 'uuid' }),
        }),
        body: ChangeBody,
        response: { 204: Type.Null(), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { channel, id } = request.params;
      const notFound = fail('message_not_found', 'No such message of this channel');
      const message = await deps.channelRecord.get(id);
      if (message === null || message.channel !== channel) {
        return reply.code(404).send(notFound);
      }
      const now = deps.clock.now();
      const body = request.body;
      await deps.channelRecord.update(id, {
        ...(body.edited === true ? { editedAt: now } : {}),
        ...(body.removed === true ? { removedAt: now } : {}),
        ...(body.state === undefined ? {} : { state: body.state }),
        ...(body.printerIds === undefined ? {} : { printerIds: body.printerIds }),
        ...(body.notificationIds === undefined ? {} : { notificationIds: body.notificationIds }),
        ...(body.rang === undefined ? {} : { rang: body.rang }),
      });
      return reply.code(204).send(null);
    },
  );

  api.get(
    '/api/channel-links/:channel/messages',
    {
      config: { permission: 'channels.link' },
      schema: {
        tags,
        description:
          'The messages the channel sent from `since` on (48 hours ago when left out) that are still in their chats, oldest first, so an extension can edit what it sent before a restart.',
        params: ChannelParams,
        querystring: Type.Object({ since: Type.Optional(Type.String({ format: 'date-time' })) }),
        response: { 200: Type.Object({ messages: Type.Array(ChannelMessageSchema) }) },
      },
    },
    async (request) => {
      const since =
        request.query.since === undefined
          ? new Date(deps.clock.now().getTime() - EDITABLE_MS)
          : new Date(request.query.since);
      return { messages: await deps.channelRecord.editable(request.params.channel, since) };
    },
  );

  api.post(
    '/api/channel-links/:channel/presses',
    {
      config: { permission: 'channels.link' },
      schema: {
        tags,
        description:
          'A channel extension records a press of a button: the chat it was in, the person (by their id in the channel, `actor`, or through the private chat `from`, which they linked), the message (by the channel’s own id) and the action. A person or a message the record does not know is kept as null.',
        params: ChannelParams,
        body: PressBody,
        response: { 201: Type.Object({ press: ChannelPressSchema }) },
      },
    },
    async (request, reply) => {
      const { channel } = request.params;
      const body = request.body;
      const from =
        body.actor === undefined
          ? await linkOf(channel, body.from ?? body.address)
          : await deps.channels.linkByActor(channel, body.actor);
      const press = await deps.channelRecord.addPress({
        channel,
        address: body.address,
        ref: body.ref ?? null,
        userId: from !== null && from.chatKind === 'private' ? from.userId : null,
        action: body.action,
        at: deps.clock.now(),
      });
      return reply.code(201).send({ press });
    },
  );

  api.get(
    '/api/channel-record',
    {
      config: { permission: 'notifications.manage' },
      schema: {
        tags: ['notifications'],
        description:
          'The messages channels sent and the presses people made from `from` until before `to` (until now when left out), oldest first, for measuring how the farm is told. The record reaches back the farm’s `deliveryLogDays`.',
        querystring: Type.Object({
          from: Type.String({ format: 'date-time' }),
          to: Type.Optional(Type.String({ format: 'date-time' })),
        }),
        response: {
          200: Type.Object({
            messages: Type.Array(ChannelMessageSchema),
            presses: Type.Array(ChannelPressSchema),
          }),
        },
      },
    },
    async (request) => {
      const to = request.query.to === undefined ? null : new Date(request.query.to);
      return deps.channelRecord.between(new Date(request.query.from), to);
    },
  );
}
