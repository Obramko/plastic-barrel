import { Type, type TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { LANGUAGES, type Language, type NothingWhy } from '@plastic-barrel/core';
import type { FastifyInstance } from 'fastify';
import { type DispatcherMessagesDeps, dispatcherMessages } from '../free-printers.ts';
import { DateTime } from '../schemas.ts';

const NOTHING_WHY = [
  'no_queues',
  'empty',
  'no_fit',
  'conditions',
  'colour',
  'taken',
  'paused',
] as const;

const Reason = Type.Union([
  Type.Object({ kind: Type.Literal('manual') }),
  Type.Object({
    kind: Type.Literal('nothing'),
    why: Type.Unsafe<NothingWhy>({
      type: 'string',
      enum: [...NOTHING_WHY],
      description:
        'Why the scheduler gives the printer nothing (scheduler rethink 7.5): `no_queues` it ' +
        'walks no queue, `empty` its queues hold nothing to print, `no_fit` nothing fits it, ' +
        '`conditions` nothing passes the queues’ conditions now, `colour` nothing takes its ' +
        'loaded spool, `taken` printers decided before it took what was left.',
    }),
    spool: Type.Union([
      Type.Object({ material: Type.String(), colour: Type.Union([Type.String(), Type.Null()]) }),
      Type.Null(),
    ]),
    emptyTools: Type.Optional(
      Type.Array(Type.Integer({ minimum: 0 }), {
        description:
          'The empty tools of a printer with several that a fitting plate of its queues needs; ' +
          'absent when there are none.',
      }),
    ),
  }),
  Type.Null(),
]);

const DispatcherMessageSchema = Type.Object({
  channel: Type.String(),
  address: Type.String(),
  language: Type.Unsafe<Language>({ type: 'string', enum: [...LANGUAGES] }),
  timeZone: Type.String(),
  key: Type.String({
    description: 'The group, stable while it lasts: one message per chat and key.',
  }),
  location: Type.Object({ id: Type.String(), name: Type.String() }),
  severalLocations: Type.Boolean(),
  clearedAt: DateTime,
  clearedBy: Type.Array(Type.String(), {
    description:
      'Who cleared the group’s plates, by username; a clear from a printer names nobody.',
  }),
  schedulerOff: Type.Boolean({ description: 'The scheduler is off: no printer starts by itself.' }),
  printers: Type.Array(
    Type.Object({
      id: Type.String(),
      name: Type.String(),
      state: Type.Union(
        [
          Type.Literal('free'),
          Type.Literal('pending'),
          Type.Literal('started'),
          Type.Literal('other'),
        ],
        {
          description:
            '`free` waits for a print and has waited `freePrintersNoticeMin`; `pending` waits, ' +
            'not that long yet; `started` printed since; `other` no longer waits for another ' +
            'reason (out of service, a check, a print block, offline, a start the scheduler ' +
            'made or that waits for a person, or a plate it chooses with the rest of its visit).',
        },
      ),
      reason: Reason,
    }),
  ),
  done: Type.Boolean({
    description: 'No printer of the group waits any more: a chat that told of it says so.',
  }),
});

/**
 * The feed of messages about free printers for the dispatchers (notifications design 8, plan
 * phase 4), for channel extensions.
 */
export function dispatcherMessageRoutes(app: FastifyInstance, deps: DispatcherMessagesDeps): void {
  app.withTypeProvider<TypeBoxTypeProvider>().get(
    '/api/channel-links/dispatcher-messages',
    {
      config: { permission: 'channels.link' },
      schema: {
        tags: ['channels'],
        description:
          'The messages about free printers each dispatcher’s private chat should show now ' +
          '(notifications design 8): one per group of printers cleared within one visit, ' +
          'for the people with `prints.dispatch` and `printers.view` whose chat has ' +
          'notifications on, whatever their shift. A printer is free `freePrintersNoticeMin` ' +
          'after its plate was cleared while nothing has begun on it and the scheduler will not ' +
          'start it: every such printer while the scheduler is off, else a printer in Manual ' +
          'and a printer in auto the scheduler gives nothing, with its reason. A channel sends a ' +
          'group without a sound once it has a free printer, edits it as printers start, and ' +
          'edits it once more when it is `done`. Clears of the last 24 hours count; ' +
          '`freePrintersNoticeMin` 0 lists nothing. Group chats get nothing.',
        querystring: Type.Object({ channel: Type.String() }),
        response: { 200: Type.Array(DispatcherMessageSchema) },
      },
    },
    async (request) => dispatcherMessages(deps, request.query.channel),
  );
}
