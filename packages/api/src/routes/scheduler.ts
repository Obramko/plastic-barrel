import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FarmRuntime, SchedulerMode } from '@plastic-barrel/core';
import type {
  AccountRepository,
  ChannelRepository,
  ColourRepository,
  PlateRepository,
  PlayerDecisionRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import type { PlayerRuntime } from '../player-runtime.ts';
import { type DecisionOut, DecisionSchema, decisionOut } from '../scheduler-decisions.ts';
import type { NextDecision } from '../scheduler-next.ts';
import { DateTime, ErrorBody, IdParams } from '../schemas.ts';
import { ActorQuery, ChatParams, linkedChatUser } from './chat-person.ts';

const ModeSchema = Type.Union([Type.Literal('off'), Type.Literal('on')], {
  description:
    'Whether automatic starts are on (`schedulerMode`): `on`, every queue’s scheduler starts printers in auto; `off`, nothing starts by itself.',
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
  '404 `printer_not_found`; 409 `nothing_to_confirm` when no start waits on the printer; 403 ' +
  '`missing_permission` for `saveCompatibility` without `filaments.map`.';

const NextSchema = Type.Object({
  ...DecisionSchema.properties,
  clearedAt: Type.Union([DateTime, Type.Null()], {
    description:
      'For a printer that prints or waits to be cleared: when the forecast’s visit clears it; the ' +
      'decision is then its first planned start in that forecast, or why the forecast starts ' +
      'nothing on it. Null for a free printer, decided as if it alone were ready now.',
  }),
});

const LogEntrySchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  at: Type.String({ format: 'date-time' }),
  scheduler: Type.String({
    description:
      'The scheduler that decided: `player`, or an outside scheduler’s id (rethink spec 11.6j).',
  }),
  printerId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
  printerName: Type.String({ description: 'The printer’s name at the time.' }),
  kind: Type.Union([Type.Literal('start'), Type.Literal('nothing')]),
  queueId: Type.Union([Type.String(), Type.Null()]),
  rowId: Type.Union([Type.String(), Type.Null()]),
  plateId: Type.Union([Type.String(), Type.Null()]),
  sentence: Type.String(),
  outcome: Type.Union([
    Type.Literal('started'),
    Type.Literal('waiting'),
    Type.Literal('dropped'),
    Type.Literal('none'),
  ]),
  outcomeReason: Type.Union([Type.String(), Type.Null()]),
  decision: Type.Union([DecisionSchema, Type.Null()], {
    description: 'The decision as data, as `decisions` gives it, with what the farm did.',
  }),
  input: Type.Unknown({
    description:
      'What mattered of the snapshot: the printer, and its location’s visits and presence end.',
  }),
});

export interface SchedulerRouteDeps {
  farm: Pick<FarmRuntime, 'view' | 'views'>;
  /** The farm setting `schedulerMode` in force. */
  mode: () => Promise<SchedulerMode>;
  channels: ChannelRepository;
  accounts: AccountRepository;
  plates: Pick<PlateRepository, 'version'>;
  colours: Pick<ColourRepository, 'getProfile' | 'linkProfile'>;
  decisionLog: Pick<PlayerDecisionRepository, 'list'>;
  /** The scheduler at work; set once the server built it. */
  player: () => Pick<PlayerRuntime, 'last' | 'confirm' | 'waiting'>;
  /** What each of these printers takes next (spec 14.4). */
  next(printerIds: readonly string[]): Promise<NextDecision[]>;
}

/**
 * The scheduler's decisions over the API (rethink spec 11.5, 12): the last run's decision for every
 * ready printer, the decision log, and the confirmation of a start that waits for a person.
 */
export function schedulerRoutes(app: FastifyInstance, deps: SchedulerRouteDeps): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['scheduler'];

  /**
   * Confirms the start that waits on the printer (spec 10.4). With `save`, each slot's filament
   * profile that is linked to no filament is linked to the filament loaded now.
   */
  async function confirm(printerId: string, reply: FastifyReply, by: string | null, save: boolean) {
    const view = deps.farm.view(printerId);
    if (view === null) {
      return reply.code(404).send(fail('printer_not_found', 'No such printer'));
    }
    const player = deps.player();
    const waiting = player
      .last()
      ?.decisions.find((one) => one.printerId === printerId && one.outcome === 'waiting');
    if (player.waiting(printerId) === null || waiting?.kind !== 'start') {
      return reply
        .code(409)
        .send(fail('nothing_to_confirm', 'Nothing on this printer awaits a start confirmation'));
    }
    const linked: Array<{ slot: number; filamentProfileId: string; filamentId: string }> = [];
    const filamentId = view.spool?.filamentId ?? null;
    if (save && filamentId !== null && waiting.awaitsConfirmation.includes('filament_unmapped')) {
      const version = await deps.plates.version(waiting.versionId);
      for (const slot of version?.slots ?? []) {
        const profile = await deps.colours.getProfile(slot.filamentProfileId);
        if (profile === null || profile.filamentIds.length > 0) continue;
        await deps.colours.linkProfile(slot.filamentProfileId, [filamentId]);
        linked.push({ slot: slot.slot, filamentProfileId: slot.filamentProfileId, filamentId });
      }
    }
    await player.confirm(printerId, by);
    const last = player.last();
    const after = last?.decisions.find((one) => one.printerId === printerId);
    return {
      decision: after === undefined || last?.input == null ? null : decisionOut(after, last.input),
      linked,
    };
  }

  api.get(
    '/api/scheduler/decisions',
    {
      config: { permission: 'printers.view', kiosk: true },
      schema: {
        tags,
        description:
          'What the scheduler decided at its last run, one entry per printer it decided for: a plate ' +
          'to start, with its queue, row, the rule that chose it, the queues passed over and the ' +
          'candidates that lost, or why the printer starts nothing; with the sentence and what the ' +
          'farm did. Empty while the switch is off. The event stream sends `scheduler` when a ' +
          'printer’s decision changes (docs/api/events.md).',
        response: {
          200: Type.Object({
            mode: ModeSchema,
            at: Type.Union([Type.String({ format: 'date-time' }), Type.Null()], {
              description: 'When the last run decided; null before the first.',
            }),
            decisions: Type.Array(DecisionSchema),
          }),
        },
      },
    },
    async () => {
      const last = deps.player().last();
      const input = last?.input ?? null;
      return {
        mode: await deps.mode(),
        at: last?.at.toISOString() ?? null,
        decisions:
          input === null ? [] : (last?.decisions ?? []).map((one) => decisionOut(one, input)),
      };
    },
  );

  api.get(
    '/api/scheduler/next',
    {
      config: { permission: 'printers.view', kiosk: true },
      schema: {
        tags,
        description:
          'What the schedulers would start next on each printer in auto (rethink spec 14.4, the ' +
          'tiles’ “Next”); none while auto starts are off. A free printer is decided as if it alone ' +
          'were ready now. A printer that prints or waits to be cleared gets its first planned ' +
          'start in its location’s forecast, the one the time bars draw, from when a visit clears ' +
          'it (`clearedAt`); when the forecast starts nothing on it, why. Nothing starts; ' +
          '`outcome` is `suggested`. The answer changes as the queues and the farm change.',
        response: { 200: Type.Object({ decisions: Type.Array(NextSchema) }) },
      },
    },
    async () => {
      // While auto starts are off no scheduler runs, so none suggests (spec 11.6c).
      if ((await deps.mode()) === 'off') return { decisions: [] };
      const ids = deps.farm
        .views()
        .filter((view) => view.mode === 'auto')
        .map((view) => view.id);
      if (ids.length === 0) return { decisions: [] };
      const answers = await deps.next(ids);
      return {
        decisions: answers.map(({ decision, clearedAt, input }) => ({
          ...decisionOut(decision, input),
          clearedAt,
        })),
      };
    },
  );

  api.get(
    '/api/scheduler/decision-log',
    {
      config: { permission: 'printers.view' },
      schema: {
        tags,
        description:
          'The scheduler’s decision log, newest first (rethink spec 12.2): every start, every start ' +
          'that waits or that the server’s check dropped, and every change of why an idle printer ' +
          'starts nothing. Kept 30 days. `before` pages back.',
        querystring: Type.Object({
          printerId: Type.Optional(Type.String({ format: 'uuid' })),
          before: Type.Optional(Type.String({ format: 'date-time' })),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 500, default: 100 })),
        }),
        response: { 200: Type.Object({ entries: Type.Array(LogEntrySchema) }) },
      },
    },
    async (request) => {
      const { printerId, before, limit = 100 } = request.query;
      const entries = await deps.decisionLog.list({
        ...(printerId === undefined ? {} : { printerId }),
        ...(before === undefined ? {} : { before: new Date(before) }),
        limit,
      });
      return {
        entries: entries.map(({ versionId: _, acted: __, at, reasons, ...entry }) => ({
          ...entry,
          at: at.toISOString(),
          // An outside scheduler's answer dropped before it became a decision keeps no reasons.
          decision:
            reasons !== null && typeof reasons === 'object' && 'printerId' in reasons
              ? (reasons as DecisionOut)
              : null,
        })),
      };
    },
  );

  api.post(
    '/api/printers/:id/start-confirmation',
    {
      config: { permission: 'printers.operate', kiosk: true },
      schema: {
        tags,
        description:
          'Confirms the start that waits for a person on the printer (rethink spec 10.4): after a ' +
          'print block that does not start by itself, for a plate with a filament change at a ' +
          'pause, or a slot whose filament profile is linked to no filament. The scheduler starts ' +
          'it at once if it still picks the same plate. ' +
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
      return confirm(request.params.id, reply, principal?.userId ?? null, save);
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
      return confirm(request.params.printerId, reply, user.userId, save);
    },
  );
}
