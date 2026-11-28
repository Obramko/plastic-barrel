import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { SCHEDULER_MODES } from '@plastic-barrel/core';
import { RECORDED_SCHEDULER_MODES } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { ErrorBody, fail } from '../errors.ts';
import type { SchedulerModeState, SchedulerModeSwitch } from '../scheduler-mode.ts';
import { DateTime } from '../schemas.ts';

const ModeSetting = Type.Unsafe<(typeof SCHEDULER_MODES)[number]>({
  type: 'string',
  enum: [...SCHEDULER_MODES],
  description:
    'Whether automatic starts are on: `on`, every queue’s scheduler starts printers in auto; `off`, nothing starts by itself (rethink spec 11.6c).',
});

/** A mode in the history, which keeps the old engine's `shadow`. */
const RecordedMode = Type.Unsafe<(typeof RECORDED_SCHEDULER_MODES)[number]>({
  type: 'string',
  enum: [...RECORDED_SCHEDULER_MODES],
  description:
    'A mode a change recorded: `off`, `on` (automatic starts; the old engine’s starts before 23 ' +
    'November 2026 read the same), or the old engine’s `shadow` (decided without acting).',
});

/** The scheduler's mode and who set it (scheduler switch spec 10.2). */
export const SchedulerModeStateSchema = Type.Object({
  mode: ModeSetting,
  changedAt: Type.Union([DateTime, Type.Null()], {
    description: 'When the mode last changed; `null` before the first recorded change.',
  }),
  changedBy: Type.Union([Type.String(), Type.Null()], {
    description: 'The username of whoever changed it last; `null` before the first.',
  }),
});

const ChangeSchema = Type.Object({
  from: RecordedMode,
  to: RecordedMode,
  at: DateTime,
  by: Type.String({ description: 'The username of whoever changed it, at the time.' }),
});

/** The state as routes and the event stream send it. */
export interface SchedulerModeOut {
  mode: SchedulerModeState['mode'];
  changedAt: Date | null;
  changedBy: string | null;
}

export function schedulerModeOut(state: SchedulerModeState): SchedulerModeOut {
  return { mode: state.mode, changedAt: state.changedAt, changedBy: state.changedBy };
}

/** The scheduler switch on the farm page (scheduler switch spec, section 10). */
export function schedulerModeRoutes(
  app: FastifyInstance,
  deps: { schedulerMode: SchedulerModeSwitch },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['scheduler'];
  const modes = deps.schedulerMode;

  api.get(
    '/api/scheduler/mode',
    {
      config: { permission: 'printers.view', kiosk: true },
      schema: {
        tags,
        description:
          'Whether automatic starts are on (`on` or `off`) and who changed it last, for the switch ' +
          'on the farm page. The event stream sends `scheduler_mode` when it changes.',
        response: { 200: SchedulerModeStateSchema },
      },
    },
    async () => schedulerModeOut(await modes.state()),
  );

  api.put(
    '/api/scheduler/mode',
    {
      config: { permission: 'scheduler.mode' },
      schema: {
        tags,
        description:
          'Switches automatic starts on (`on`: every queue’s scheduler starts printers in auto) or ' +
          'off (`off`: nothing starts by itself). The old engine’s `shadow` is refused as invalid ' +
          '(400). The mode already in force changes nothing. Every change is recorded and ' +
          'announced to the group chats and to everyone who may switch.',
        body: Type.Object({ mode: ModeSetting }),
        response: { 200: SchedulerModeStateSchema, 400: ErrorBody },
      },
    },
    async (request, reply) => {
      const principal = request.principal;
      if (principal === null) return reply.code(400).send(fail('invalid_request', 'No caller'));
      const state = await modes.switchTo(request.body.mode, {
        userId: principal.userId,
        username: principal.username,
      });
      return schedulerModeOut(state);
    },
  );

  api.get(
    '/api/scheduler/mode-changes',
    {
      config: { permission: 'printers.view' },
      schema: {
        tags,
        description: 'The recorded changes of the scheduler’s mode, newest first.',
        querystring: Type.Object({
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, default: 20 })),
        }),
        response: { 200: Type.Object({ changes: Type.Array(ChangeSchema) }) },
      },
    },
    async (request) => {
      const changes = await modes.changes(request.query.limit ?? 20);
      return {
        changes: changes.map((change) => ({
          from: change.from,
          to: change.to,
          at: change.at,
          by: change.by,
        })),
      };
    },
  );
}
