import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  type ClearingHold,
  type FarmRuntime,
  HOLD_NOTE_MAX,
  HoldRuleError,
} from '@plastic-barrel/core';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { DateTime, ErrorBody } from '../schemas.ts';

/** A clearing hold as the API sends it (spec 4.2.15). */
export const HoldSchema = Type.Object({
  id: Type.String(),
  note: Type.String({ description: 'Why the farm is on hold, such as "visitors on site".' }),
  setBy: Type.String({ description: 'The username of whoever set the hold or changed it last.' }),
  startedAt: DateTime,
  endsAt: Type.Union([DateTime, Type.Null()], {
    description: 'When the hold ends by itself; `null` when only a person ends it.',
  }),
});

export interface HoldOut {
  id: string;
  note: string;
  setBy: string;
  startedAt: Date;
  endsAt: Date | null;
}

export function holdOut(hold: ClearingHold): HoldOut {
  return {
    id: hold.id,
    note: hold.note,
    setBy: hold.setBy,
    startedAt: hold.startedAt,
    endsAt: hold.endsAt,
  };
}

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
      config: { permission: 'printers.view' },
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
          '`clearing_hold_changed` notifications.',
        body: Type.Object({
          note: Type.String({ maxLength: HOLD_NOTE_MAX * 2 }),
          endsAt: Type.Optional(
            Type.Union([Type.String({ format: 'date-time' }), Type.Null()], {
              description:
                'When the hold ends by itself, in the future; `null` for a hold only a person ' +
                'ends. Left out, the current end stays.',
            }),
          ),
        }),
        response: { 200: HoldBody, 400: ErrorBody },
      },
    },
    async (request, reply) => {
      const principal = request.principal;
      if (principal === null) return reply.code(400).send({ error: 'No caller' });
      const { note, endsAt } = request.body;
      try {
        const hold = await deps.farm.setHold({
          note,
          ...(endsAt === undefined ? {} : { endsAt: endsAt === null ? null : new Date(endsAt) }),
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
          'Ends the hold in force; it is announced as a `clearing_hold_ended` notification. 404 ' +
          'when there is none.',
        response: { 204: Type.Null(), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const principal = request.principal;
      const ended =
        principal === null
          ? null
          : await deps.farm.endHold({ userId: principal.userId, username: principal.username });
      if (ended === null) return reply.code(404).send({ error: 'No clearing hold is in force' });
      return reply.code(204).send(null);
    },
  );
}
