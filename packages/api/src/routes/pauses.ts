import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { type FarmHooks, QueueRuleError } from '@plastic-barrel/core';
import {
  PAUSE_KINDS,
  type Pause,
  type PauseKind,
  type PauseRepository,
  type QueueRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import Type from 'typebox';
import { ErrorBody, fail } from '../errors.ts';
import { announceQueues, may } from './queues.ts';

const Kind = Type.Union(
  [Type.Literal('queue'), Type.Literal('row'), Type.Literal('part'), Type.Literal('product')],
  {
    description:
      '`queue` and `row` pause in their queue; `part` every row of the farm that makes the part; `product` every row of an order for the product (rethink spec 11.7a).',
  },
);

const PauseSchema = Type.Object({
  kind: Kind,
  targetId: Type.String(),
  until: Type.Union([Type.String({ format: 'date-time' }), Type.Null()], {
    description: 'When it ends by itself; null until a person resumes it.',
  }),
  by: Type.String({ description: 'Who paused it.' }),
  at: Type.String({ format: 'date-time' }),
});

const out = (pause: Pause) => ({
  kind: pause.kind,
  targetId: pause.targetId,
  until: pause.until?.toISOString() ?? null,
  by: pause.by,
  at: pause.at.toISOString(),
});

/** Pausing and resuming queues, rows, parts and products (rethink spec 11.7). */
export function pauseRoutes(
  app: FastifyInstance,
  deps: {
    pauses: PauseRepository;
    queues: Pick<QueueRepository, 'get' | 'row' | 'allIds'>;
    hooks: FarmHooks;
    clock: { now(): Date };
    onHookError: (error: unknown, tap: string) => void;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['queues'];

  /** Whether the person may pause it, and the queues to tell; null when it does not exist. */
  async function reach(
    request: FastifyRequest,
    kind: PauseKind,
    id: string,
  ): Promise<{ allowed: boolean; queueIds: string[] } | null> {
    const has = (permission: string) => request.principal?.permissions.has(permission) ?? false;
    try {
      if (kind === 'queue') {
        const queue = await deps.queues.get(id);
        return { allowed: may(request, queue.owner, 'structure'), queueIds: [queue.id] };
      }
      if (kind === 'row') {
        const row = await deps.queues.row(id);
        const queue = await deps.queues.get(row.queueId);
        return { allowed: may(request, queue.owner, 'rows'), queueIds: [queue.id] };
      }
    } catch (error) {
      if (error instanceof QueueRuleError) return null;
      throw error;
    }
    return { allowed: has('queues.rows'), queueIds: await deps.queues.allIds() };
  }

  api.get(
    '/api/pauses',
    {
      config: { permission: 'queues.view' },
      schema: {
        tags,
        description: 'The pauses in force (rethink spec 11.7), oldest first.',
        response: { 200: Type.Object({ pauses: Type.Array(PauseSchema) }) },
      },
    },
    async () => ({ pauses: (await deps.pauses.inForce(deps.clock.now())).map(out) }),
  );

  api.put(
    '/api/pauses/:kind/:id',
    {
      config: { permission: ['queues.rows', 'queues.manage', 'prints.start'] },
      schema: {
        tags,
        description:
          'Pauses a queue, a row, a part or a product, until a person resumes it or until `until` (rethink spec 11.7). Pausing it again changes the end. A location’s queue takes `queues.manage`, a printer’s own queue or its rows `prints.start`; rows, parts and products `queues.rows`.',
        params: Type.Object({ kind: Kind, id: Type.String({ format: 'uuid' }) }),
        body: Type.Object({
          until: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
        }),
        response: { 200: PauseSchema, 400: ErrorBody, 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { kind, id } = request.params;
      const reached = await reach(request, kind, id);
      if (reached === null) return reply.code(404).send(fail('not_found', 'Nothing to pause'));
      if (!reached.allowed)
        return reply.code(403).send(fail('missing_permission', 'You may not pause it'));
      const now = deps.clock.now();
      const until = request.body.until === null ? null : new Date(request.body.until);
      if (until !== null && until.getTime() <= now.getTime()) {
        return reply.code(400).send(fail('invalid_request', 'A pause ends later than now'));
      }
      const pause = await deps.pauses.pause({
        kind,
        targetId: id,
        until,
        byId: request.principal?.userId ?? null,
        by: request.principal?.username ?? '',
        at: now,
      });
      await announceQueues(deps.hooks, reached.queueIds, deps.onHookError);
      return out(pause);
    },
  );

  api.delete(
    '/api/pauses/:kind/:id',
    {
      config: { permission: ['queues.rows', 'queues.manage', 'prints.start'] },
      schema: {
        tags,
        description:
          'Resumes a queue, a row, a part or a product. 404 `pause_not_found` when none is paused.',
        params: Type.Object({ kind: Kind, id: Type.String({ format: 'uuid' }) }),
        response: { 204: Type.Null(), 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { kind, id } = request.params;
      const reached = await reach(request, kind, id);
      if (reached !== null && !reached.allowed) {
        return reply.code(403).send(fail('missing_permission', 'You may not resume it'));
      }
      if (!(await deps.pauses.resume(kind, id))) {
        return reply.code(404).send(fail('pause_not_found', 'It is not paused'));
      }
      await announceQueues(deps.hooks, reached?.queueIds ?? [], deps.onHookError);
      return reply.code(204).send(null);
    },
  );
}
