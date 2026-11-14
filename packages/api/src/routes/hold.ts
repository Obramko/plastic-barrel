import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  type Announcement,
  type ClearingHold,
  type FarmRuntime,
  HOLD_NOTE_MAX,
  HoldRuleError,
} from '@plastic-barrel/core';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { DateTime, ErrorBody } from '../schemas.ts';
import { Recipients } from './print-blocks.ts';

/** A clearing hold as the API sends it (spec 4.2.15). */
export const HoldSchema = Type.Object({
  id: Type.String(),
  note: Type.String({ description: 'Why the farm is on hold, such as "visitors on site".' }),
  setBy: Type.String({ description: 'The username of whoever set the hold or changed it last.' }),
  startedAt: DateTime,
  endsAt: Type.Union([DateTime, Type.Null()], {
    description: 'When the hold ends by itself; `null` when only a person ends it.',
  }),
  announce: Type.Object(
    {
      recipients: Recipients,
      groupChats: Type.Boolean(),
    },
    { description: 'Whom the hold tells when it is changed or runs out (scheduler spec 5.8).' },
  ),
});

export interface HoldOut {
  id: string;
  note: string;
  setBy: string;
  startedAt: Date;
  endsAt: Date | null;
  announce: Announcement;
}

export function holdOut(hold: ClearingHold): HoldOut {
  return {
    id: hold.id,
    note: hold.note,
    setBy: hold.setBy,
    startedAt: hold.startedAt,
    endsAt: hold.endsAt,
    announce: hold.announce,
  };
}

const AnnounceSchema = Type.Object(
  {
    recipients: Recipients,
    groupChats: Type.Boolean({ description: 'Whether the farm’s group chats get it too.' }),
  },
  {
    description:
      'Whom the author tells (scheduler spec 5.8): nobody, the people on shift while the hold ' +
      'lasts, everyone who works at any location, the admins, or `{ userIds }` picked by hand. ' +
      'The notification names the hold’s note. Left out, the hold keeps its own choice, which is ' +
      'nobody and no group chat for a new hold; the hold’s choice is the one used when it runs ' +
      'out. Given on a set or a change, it replaces the hold’s choice.',
  },
);

const HoldBody = Type.Object({ hold: Type.Union([HoldSchema, Type.Null()]) });

/**
 * The clearing hold (spec 4.2.15): anyone who sees printers reads it; `clearing.hold` sets, changes
 * and ends it. Every change is announced as a notification and on the event stream.
 */
export function holdRoutes(app: FastifyInstance, deps: { farm: FarmRuntime }): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['hold'];

  api.get(
    '/api/hold',
    {
      config: { permission: 'printers.view', kiosk: true },
      schema: {
        tags,
        description:
          'The clearing hold in force, or `null`. While it lasts, people are asked to leave ' +
          'finished prints on the beds and the visit plan calls nobody (`onHold`); a plate ' +
          'cleared anyway is still recorded (`POST /api/printers/plate-cleared`). It stops at ' +
          '`endsAt` by the server clock.',
        response: { 200: HoldBody },
      },
    },
    async () => {
      const hold = deps.farm.hold();
      return { hold: hold === null ? null : holdOut(hold) };
    },
  );

  api.put(
    '/api/hold',
    {
      config: { permission: 'clearing.hold' },
      schema: {
        tags,
        description:
          'Puts the farm on hold, or changes the hold in force: the note and the end time are ' +
          'replaced, the caller becomes `setBy`, and `startedAt` stays. With `endsAt: null` the ' +
          'hold lasts until someone ends it; without `endsAt` a change keeps the current end and ' +
          'a new hold has none. The note is trimmed; an empty note or an end time that is not in ' +
          'the future answers 400. Setting and changing are announced as `clearing_hold_set` and ' +
          '`clearing_hold_changed` notifications as `announce` says: nobody unless it names ' +
          'someone.',
        body: Type.Object({
          note: Type.String({ maxLength: HOLD_NOTE_MAX * 2 }),
          endsAt: Type.Optional(
            Type.Union([Type.String({ format: 'date-time' }), Type.Null()], {
              description:
                'When the hold ends by itself, in the future; `null` for a hold only a person ' +
                'ends. Left out, the current end stays.',
            }),
          ),
          announce: Type.Optional(AnnounceSchema),
        }),
        response: { 200: HoldBody, 400: ErrorBody },
      },
    },
    async (request, reply) => {
      const principal = request.principal;
      if (principal === null) return reply.code(400).send({ error: 'No caller' });
      const { note, endsAt, announce } = request.body;
      try {
        const hold = await deps.farm.setHold({
          note,
          ...(endsAt === undefined ? {} : { endsAt: endsAt === null ? null : new Date(endsAt) }),
          ...(announce === undefined ? {} : { announce }),
          by: { userId: principal.userId, username: principal.username },
        });
        return { hold: holdOut(hold) };
      } catch (error) {
        if (error instanceof HoldRuleError) return reply.code(400).send({ error: error.message });
        throw error;
      }
    },
  );

  api.delete(
    '/api/hold',
    {
      config: { permission: 'clearing.hold' },
      schema: {
        tags,
        description:
          'Ends the hold in force; it is announced as a `clearing_hold_ended` notification as ' +
          '`announce` in the body says, else as the hold’s own choice (nobody unless it was set ' +
          'to tell someone). 404 when there is none.',
        body: Type.Object({ announce: Type.Optional(AnnounceSchema) }),
        response: { 204: Type.Null(), 404: ErrorBody },
      },
      // A DELETE usually has no body; that means "the hold's own choice", not a malformed request.
      preValidation: async (request) => {
        request.body ??= {};
      },
    },
    async (request, reply) => {
      const principal = request.principal;
      const ended =
        principal === null
          ? null
          : await deps.farm.endHold(
              { userId: principal.userId, username: principal.username },
              request.body.announce,
            );
      if (ended === null) return reply.code(404).send({ error: 'No clearing hold is in force' });
      return reply.code(204).send(null);
    },
  );
}
