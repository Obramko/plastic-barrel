import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  type ClearOutcome,
  type FarmRuntime,
  PlateInUseError,
  type RepairDetails,
  RepairDetailsError,
  repairDetails,
} from '@plastic-barrel/core';
import type { AccountRepository, ChannelRepository, PrintRunRepository } from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import Type from 'typebox';
import { ClearError, type PlateClearing } from '../clearing.ts';
import { fail } from '../errors.ts';
import { ErrorBody, PrinterView, RepeatResult } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';
import { ActorQuery, ChatParams, linkedChatUser } from './chat-person.ts';
import { keepSpoolFor, replaceSpoolFor, SpoolRefused } from './spools.ts';

const ClearBody = Type.Object({
  outcome: Type.Union(
    [
      Type.Literal('good'),
      Type.Literal('all_rejected'),
      Type.Literal('repair_all_rejected'),
      Type.Literal('some_rejected'),
      Type.Literal('rejects'),
      Type.Literal('repeat'),
    ],
    { description: 'What of the parts, as `POST /api/printers/plate-cleared` takes it.' },
  ),
  rejects: Type.Optional(
    Type.Record(Type.String({ format: 'uuid' }), Type.Integer({ minimum: 0 }), {
      description:
        'Rejected parts by part id, only with the outcome `rejects`, as `POST /api/printers/plate-cleared` takes it.',
    }),
  ),
  reasons: Type.Optional(
    Type.Array(Type.String(), {
      maxItems: 20,
      description:
        'Why the printer goes to repair, only with `repair_all_rejected`, as `POST /api/printers/plate-cleared` takes it.',
    }),
  ),
  note: Type.Optional(
    Type.String({
      maxLength: 400,
      description:
        'What happened, only with `repair_all_rejected`, as `POST /api/printers/plate-cleared` takes it.',
    }),
  ),
});

/**
 * What a linked chat's person does on a printer's plate or spool: clear a plate with an outcome,
 * and say a spool was replaced. Both act as the person the private chat is linked to, with their
 * permissions, so a bot answers a button press for the person who pressed it.
 */
export function channelClearRoutes(
  app: FastifyInstance,
  deps: {
    farm: FarmRuntime;
    clearing: PlateClearing;
    runs: Pick<PrintRunRepository, 'get'>;
    channels: ChannelRepository;
    accounts: AccountRepository;
    settings: SettingsService;
  },
): void {
  const chatUser = (
    request: { params: { channel: string; address: string }; query: { actor?: string } },
    reply: FastifyReply,
    permission: string,
  ) => linkedChatUser(deps, request.params, reply, permission, request.query.actor);

  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  api.post(
    '/api/channel-links/:channel/:address/runs/:runId/clear',
    {
      config: { permission: 'channels.link' },
      schema: {
        tags: ['channels'],
        description:
          'A channel extension clears the plate of a printer for a linked private chat: the ' +
          'chat’s user clears the plate the run `runId` waits on, with an outcome, exactly as ' +
          '`POST /api/printers/plate-cleared` does for one printer. The run is the token: when ' +
          'it is not the run waiting on its printer any more, because the plate was cleared ' +
          'meanwhile, the answer is 409 `stale_clear` and nothing changes. A `repeat` that does ' +
          'not start tells the chat’s user with a `repeat_not_started` notification, and the ' +
          'answer’s `repeat` says why. 404 for a chat that is not a linked private chat (a ' +
          'group is not one person) and for a run that does not exist, 403 when the chat’s user ' +
          'lacks `printers.operate`, `prints.start` for the outcome `repeat`, or `prints.reject` for `all_rejected`, `repair_all_rejected` and `rejects`. `repeat` is ' +
          '`null` for every other outcome.',
        params: Type.Object({
          ...ChatParams.properties,
          runId: Type.String({ format: 'uuid' }),
        }),
        querystring: ActorQuery,
        body: ClearBody,
        response: {
          200: Type.Object({
            printer: PrinterView,
            repeat: Type.Union([RepeatResult, Type.Null()]),
          }),
          400: ErrorBody,
          403: ErrorBody,
          404: ErrorBody,
          409: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const user = await chatUser(request, reply, 'printers.operate');
      if (user === null) return reply;
      const { outcome, rejects, reasons, note } = request.body;
      if ((outcome === 'rejects') !== (rejects !== undefined)) {
        return reply
          .code(400)
          .send(
            fail('invalid_request', 'Rejects come with the outcome `rejects`, and only with it.'),
          );
      }
      const repairing = outcome === 'repair_all_rejected';
      let details: RepairDetails | null = null;
      try {
        if (!repairing && (reasons !== undefined || note !== undefined)) {
          throw new RepairDetailsError(
            'Reasons and a note come with the outcome `repair_all_rejected`, and only with it.',
          );
        }
        if (repairing) details = repairDetails(reasons ?? [], note);
      } catch (error) {
        if (!(error instanceof RepairDetailsError)) throw error;
        return reply.code(400).send(fail('invalid_request', error.message));
      }
      if (
        (outcome === 'rejects' || outcome === 'all_rejected' || repairing) &&
        !user.permissions.includes('prints.reject')
      ) {
        return reply
          .code(403)
          .send(fail('missing_permission', 'The chat’s user lacks prints.reject'));
      }
      if (outcome === 'repeat' && !user.permissions.includes('prints.start')) {
        return reply
          .code(403)
          .send(fail('missing_permission', 'The chat’s user lacks prints.start'));
      }
      const run = await deps.runs.get(request.params.runId);
      if (run === null || run.printerId === null) {
        return reply.code(404).send(fail('not_found', 'No such run'));
      }
      const said: ClearOutcome = outcome === 'rejects' ? { rejects: rejects ?? {} } : outcome;
      try {
        const { views, repeats } = await deps.clearing.clear(
          [
            {
              printerId: run.printerId,
              runId: run.id,
              outcome: said,
              ...(details === null ? {} : { repair: { name: user.username, ...details } }),
            },
          ],
          user.userId,
          'bot',
        );
        const printer = views[0];
        if (printer === undefined) throw new Error('A clear answered no printer');
        return { printer, repeat: repeats[0] ?? null };
      } catch (error) {
        if (error instanceof ClearError) {
          return reply.code(error.status).send(fail(error.code, error.message));
        }
        if (!(error instanceof PlateInUseError)) throw error;
        return reply
          .code(409)
          .send(fail('plate_in_use', 'Cannot clear the plate while a print is on it.'));
      }
    },
  );

  api.post(
    '/api/channel-links/:channel/:address/printers/:printerId/spool-replaced',
    {
      config: { permission: 'channels.link' },
      schema: {
        tags: ['channels'],
        description:
          'A channel extension says a new, full spool of the same filament is on the printer, for ' +
          'a linked private chat: the chat’s user does what `POST /api/printers/{id}/spool-replaced` ' +
          'does without `spoolId`, and the answers are the same. 404 for a chat that is not a ' +
          'linked private chat (a group is not one person), 403 when the chat’s user lacks ' +
          '`printers.operate`.',
        params: Type.Object({
          ...ChatParams.properties,
          printerId: Type.String({ format: 'uuid' }),
        }),
        querystring: ActorQuery,
        response: {
          200: PrinterView,
          403: ErrorBody,
          404: ErrorBody,
          409: SpoolRefused,
          503: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const user = await chatUser(request, reply, 'printers.operate');
      if (user === null) return reply;
      return replaceSpoolFor(
        deps,
        request.params.printerId,
        { userId: user.userId, via: 'bot' },
        reply,
        // The answer is about the tool the farm asked about, whichever prints by now.
        deps.farm.view(request.params.printerId)?.spoolQuestion?.tool ?? undefined,
      );
    },
  );

  api.post(
    '/api/channel-links/:channel/:address/printers/:printerId/spool-kept',
    {
      config: { permission: 'channels.link' },
      schema: {
        tags: ['channels'],
        description:
          'A channel extension says "No" to "Spool replaced?" for a linked private chat: the ' +
          'chat’s user does what `POST /api/printers/{id}/spool-kept` does, and the answers are ' +
          'the same. 404 for a chat that is not a linked private chat, 403 when the chat’s user ' +
          'lacks `printers.operate`.',
        params: Type.Object({
          ...ChatParams.properties,
          printerId: Type.String({ format: 'uuid' }),
        }),
        querystring: ActorQuery,
        response: { 200: PrinterView, 403: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const user = await chatUser(request, reply, 'printers.operate');
      if (user === null) return reply;
      return keepSpoolFor(deps, request.params.printerId, reply);
    },
  );
}
