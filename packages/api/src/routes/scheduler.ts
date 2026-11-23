import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FarmRuntime, SchedulerMode } from '@plastic-barrel/core';
import type { AccountRepository, ChannelRepository } from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { DecisionSchema, ReservedStartSchema } from '../scheduler-decisions.ts';
import { ErrorBody, IdParams } from '../schemas.ts';
import { ActorQuery, ChatParams, linkedChatUser } from './chat-person.ts';

const ModeSchema = Type.Union([Type.Literal('off'), Type.Literal('shadow'), Type.Literal('on')], {
  description:
    'The scheduler mode in force (`schedulerMode`): always `off` until a scheduler returns.',
});

const DecisionAnswer = Type.Object({
  decision: Type.Union([DecisionSchema, Type.Null()], {
    description: 'The printer’s decision after the change; null when it has none.',
  }),
});

const ConfirmBody = Type.Object({
  saveCompatibility: Type.Optional(
    Type.Boolean({
      description:
        'For a start that waits because a slot’s filament profile is linked to no filament ' +
        '(`filament_unmapped`): also link each such profile to the filament loaded for its slot, ' +
        'so later starts need no confirmation. Needs `filaments.map`. Without it the confirmation ' +
        'holds for this start only.',
    }),
  ),
});

const ConfirmAnswer = Type.Object({
  ...DecisionAnswer.properties,
  linked: Type.Array(
    Type.Object({
      slot: Type.Integer({ minimum: 0 }),
      filamentProfileId: Type.String(),
      filamentId: Type.String(),
    }),
    { description: 'The links `saveCompatibility` made; empty without it.' },
  ),
});

const CONFIRM_REFUSALS =
  '404 `printer_not_found`; 409 `nothing_to_confirm`, since no scheduler reserves starts now; 403 ' +
  '`missing_permission` for `saveCompatibility` without `filaments.map`.';

export interface SchedulerRouteDeps {
  farm: Pick<FarmRuntime, 'view'>;
  /** The farm setting `schedulerMode` in force. */
  mode: () => Promise<SchedulerMode>;
  channels: ChannelRepository;
  accounts: AccountRepository;
}

/**
 * The scheduler's decisions over the API (M3 plan Task 7.5). With the old engine gone nothing
 * decides: the decisions are always empty and no start waits for a confirmation. The routes keep
 * their shape for the bots, the app and the scheduler that comes next (rethink spec 11.5).
 */
export function schedulerRoutes(app: FastifyInstance, deps: SchedulerRouteDeps): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['scheduler'];

  /** No start waits on any printer now, so a confirmation finds nothing once the printer exists. */
  async function confirm(printerId: string, reply: FastifyReply) {
    if (deps.farm.view(printerId) === null) {
      return reply.code(404).send(fail('printer_not_found', 'No such printer'));
    }
    return reply
      .code(409)
      .send(fail('nothing_to_confirm', 'Nothing on this printer awaits a start confirmation'));
  }

  api.get(
    '/api/scheduler/decisions',
    {
      config: { permission: 'printers.view', kiosk: true },
      schema: {
        tags,
        description:
          'What the scheduler decided at its last run, one entry per ready printer: a plate to ' +
          'start (with the plates it passed over and why), a wait with its reason, or a bed ' +
          'measurement, and in `reservations` the starts it reserved. No scheduler decides now, so ' +
          'both lists are always empty; the answer keeps its shape for the scheduler that comes ' +
          'next. The event stream would send `scheduler` when a printer’s decision changes ' +
          '(docs/api/events.md).',
        response: {
          200: Type.Object({
            mode: ModeSchema,
            decisions: Type.Array(DecisionSchema),
            reservations: Type.Array(ReservedStartSchema),
          }),
        },
      },
    },
    async () => ({ mode: await deps.mode(), decisions: [], reservations: [] }),
  );

  api.post(
    '/api/printers/:id/start-confirmation',
    {
      config: { permission: 'printers.operate', kiosk: true },
      schema: {
        tags,
        description:
          'Confirms the start the scheduler reserved on the printer and waits for a person: after ' +
          'a print block that does not start by itself, for a plate with a filament change at a ' +
          'pause, a spool to change first, or a slot whose filament profile is linked to no ' +
          'filament. No scheduler reserves starts now, so nothing waits on any printer. ' +
          CONFIRM_REFUSALS,
        params: IdParams,
        body: ConfirmBody,
        response: { 200: ConfirmAnswer, 403: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const { principal } = request;
      const save = request.body.saveCompatibility === true;
      if (save && principal?.permissions.has('filaments.map') !== true) {
        return reply
          .code(403)
          .send(fail('missing_permission', 'Saving the compatibility needs filaments.map'));
      }
      return confirm(request.params.id, reply);
    },
  );

  api.post(
    '/api/channel-links/:channel/:address/printers/:printerId/start-confirmation',
    {
      config: { permission: 'channels.link' },
      schema: {
        tags: ['channels'],
        description:
          'A channel extension confirms a reserved start for a linked private chat: the chat’s ' +
          'user does what `POST /api/printers/{id}/start-confirmation` does, with their own ' +
          'permissions (`printers.operate`, and `filaments.map` for `saveCompatibility`). 404 ' +
          '`link_not_found` for a chat that is not a linked private chat (a group is not one ' +
          `person). ${CONFIRM_REFUSALS}`,
        params: Type.Object({
          ...ChatParams.properties,
          printerId: Type.String({ format: 'uuid' }),
        }),
        querystring: ActorQuery,
        body: ConfirmBody,
        response: { 200: ConfirmAnswer, 403: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const user = await linkedChatUser(
        deps,
        request.params,
        reply,
        'printers.operate',
        request.query.actor,
      );
      if (user === null) return reply;
      const save = request.body.saveCompatibility === true;
      if (save && !user.permissions.includes('filaments.map')) {
        return reply
          .code(403)
          .send(fail('missing_permission', 'The chat’s user lacks filaments.map'));
      }
      return confirm(request.params.printerId, reply);
    },
  );
}
