import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FarmHooks } from '@plastic-barrel/core';
import {
  type OutsideScheduler,
  type OutsideSchedulerRepository,
  OutsideSchedulerTaken,
  type QueueRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { ErrorBody, fail } from '../errors.ts';
import { announceQueues } from './queues.ts';

/** The id an outside scheduler chooses: lower case letters, digits and dashes (spec 11.6h). */
export const SCHEDULER_ID = '^[a-z0-9][a-z0-9-]{1,62}$';

const SchedulerSchema = Type.Object(
  {
    id: Type.String(),
    name: Type.String({ description: 'The name people see, such as “Longest plate first”.' }),
    builtIn: Type.Boolean({ description: 'True for the simple player, which runs in the server.' }),
    imagines: Type.Boolean({
      description:
        'Whether it answers imagined situations for the forecast, the print dialog and the tiles.',
    }),
    lastSeenAt: Type.Union([Type.String({ format: 'date-time' }), Type.Null()], {
      description: 'When it last read a request or answered; null for the player and before that.',
    }),
    waitingSince: Type.Union([Type.String({ format: 'date-time' }), Type.Null()], {
      description:
        'Since when printers wait for its answer while auto starts are on; null when none waits.',
    }),
    waitingPrinterIds: Type.Array(Type.String(), {
      description: 'The printers that wait for its answer now.',
    }),
  },
  { description: 'A scheduler a queue can name (rethink spec 11.6b, 11.6h).' },
);

export interface SchedulerRoutesDeps {
  outsideSchedulers: OutsideSchedulerRepository;
  queues: Pick<QueueRepository, 'moveScheduler'>;
  hooks: FarmHooks;
  clock: { now(): Date };
  /** Since when printers wait for an outside scheduler, and which; none for the player. */
  waiting?(schedulerId: string): { since: Date; printerIds: string[] } | null;
  onError(error: unknown, tap: string): void;
}

/** The simple player as the list names it. */
const PLAYER = {
  id: 'player',
  name: 'Simple player',
  builtIn: true,
  imagines: true,
  lastSeenAt: null,
  waitingSince: null,
  waitingPrinterIds: [],
};

/** Registration of outside schedulers and the list a queue's scheduler field offers. */
export function outsideSchedulerRoutes(app: FastifyInstance, deps: SchedulerRoutesDeps): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['scheduler'];
  const out = (scheduler: OutsideScheduler) => {
    const waiting = deps.waiting?.(scheduler.id) ?? null;
    return {
      id: scheduler.id,
      name: scheduler.name,
      builtIn: false,
      imagines: scheduler.imagines,
      lastSeenAt: scheduler.lastSeenAt?.toISOString() ?? null,
      waitingSince: waiting?.since.toISOString() ?? null,
      waitingPrinterIds: waiting?.printerIds ?? [],
    };
  };

  api.get(
    '/api/schedulers',
    {
      config: { permission: 'queues.view' },
      schema: {
        tags,
        description:
          'The schedulers a queue can name: the simple player and every registered outside scheduler, by name.',
        response: { 200: Type.Object({ schedulers: Type.Array(SchedulerSchema) }) },
      },
    },
    async () => ({
      schedulers: [PLAYER, ...(await deps.outsideSchedulers.list()).map(out)],
    }),
  );

  api.put(
    '/api/schedulers/:id',
    {
      config: { permission: 'scheduler.decide' },
      schema: {
        tags,
        description:
          'An outside scheduler registers itself, or registers again with a new name or capability ' +
          '(rethink spec 11.6h). It needs an API token with `scheduler.decide`; the id stays with ' +
          'that token, and another token takes it over only once the first is revoked: 409 ' +
          '`scheduler_taken`. 400 `token_needed` for a signed-in session.',
        params: Type.Object({
          id: Type.String({ pattern: SCHEDULER_ID, not: { const: 'player' } }),
        }),
        body: Type.Object({
          name: Type.String({ minLength: 1, maxLength: 60 }),
          imagines: Type.Boolean(),
        }),
        response: { 200: SchedulerSchema, 400: ErrorBody, 403: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const tokenId = request.principal?.tokenId ?? null;
      if (tokenId === null) {
        return reply
          .code(400)
          .send(fail('token_needed', 'An outside scheduler registers with an API token'));
      }
      try {
        const registered = await deps.outsideSchedulers.register(
          {
            id: request.params.id,
            name: request.body.name.trim(),
            tokenId,
            imagines: request.body.imagines,
          },
          deps.clock.now(),
        );
        return out(registered);
      } catch (error) {
        if (!(error instanceof OutsideSchedulerTaken)) throw error;
        return reply.code(409).send(fail('scheduler_taken', 'Another token answers for this id'));
      }
    },
  );

  api.delete(
    '/api/schedulers/:id',
    {
      config: { permission: 'scheduler.mode' },
      schema: {
        tags,
        description:
          'Removes an outside scheduler’s registration; the queues that named it move to the simple player.',
        params: Type.Object({ id: Type.String() }),
        response: { 204: Type.Null(), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const removed = await deps.outsideSchedulers.remove(request.params.id);
      if (!removed) return reply.code(404).send(fail('scheduler_not_found', 'No such scheduler'));
      const moved = await deps.queues.moveScheduler(request.params.id, 'player');
      await announceQueues(deps.hooks, moved, deps.onError);
      return reply.code(204).send(null);
    },
  );
}
