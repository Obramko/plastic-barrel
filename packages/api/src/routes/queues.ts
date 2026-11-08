import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { callSafely, type FarmHooks, QueueRuleError } from '@plastic-barrel/core';
import type { PrinterRepository, QueueRepository } from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { ErrorBody, IdParams } from '../schemas.ts';

const MAX_IDS = 1000;

const Id = Type.String({ format: 'uuid' });

const PartsOrderSchema = Type.Union([Type.Literal('balanced_kits'), Type.Literal('part_by_part')], {
  description:
    '`balanced_kits` spreads the parts of an order over the plates so whole kits come out together; ' +
    '`part_by_part` finishes one part before the next.',
});

const CustomerId = Type.Union([Type.Null(), Id], {
  description: 'The customer whose queue it is; null for a queue of everyone’s work.',
});

/** A queue as the API sends it (M2c spec 3.4). */
export const QueueSchema = Type.Object({
  id: Id,
  name: Type.String(),
  priority: Type.Integer({
    description: '1 is the highest; the priorities run 1 to n with no gaps.',
  }),
  partsOrder: PartsOrderSchema,
  customerId: CustomerId,
  printerIds: Type.Array(Id, {
    description:
      'The printers that serve the queue. An archived printer keeps its place but is left out.',
  }),
});

/** Tells the `queueChanged` listeners about each queue, once. */
export async function announceQueues(
  hooks: FarmHooks,
  queueIds: Iterable<string>,
  onError: (error: unknown, tap: string) => void,
): Promise<void> {
  for (const queueId of new Set(queueIds)) {
    await callSafely(hooks.queueChanged, { queueId }, onError);
  }
}

/**
 * The answer for a queue change the rules refused. `missing` says which answer an unknown id gets:
 * the queue of the path is a 404, anything else a request naming something that is not there.
 */
function sendQueueRuleError(
  reply: FastifyReply,
  error: QueueRuleError,
  missing: {
    status: 404 | 400;
    code: 'queue_not_found' | 'unknown_queue' | 'unknown_printer' | 'unknown_customer';
  },
): FastifyReply {
  switch (error.code) {
    case 'not_found':
      return reply.code(missing.status).send(fail(missing.code, error.message));
    case 'last_queue':
      return reply.code(409).send(fail('last_queue', error.message));
    case 'same_queue':
      return reply.code(409).send(fail('same_queue', error.message));
    case 'order_mismatch':
      return reply.code(400).send(fail('order_mismatch', error.message));
  }
}

const NotFound = fail('queue_not_found', 'No such queue');

/**
 * Queues and the printers that serve them. Everyone signed in reads the queues; `queues.manage`
 * creates, changes, orders and removes them and chooses their printers (M2c spec 3.4).
 */
export function queueRoutes(
  app: FastifyInstance,
  deps: {
    queues: QueueRepository;
    printers: Pick<PrinterRepository, 'get'>;
    hooks: FarmHooks;
    onHookError: (error: unknown, tap: string) => void;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['queues'];
  const manage = { permission: 'queues.manage' } as const;
  const announce = (ids: Iterable<string>) => announceQueues(deps.hooks, ids, deps.onHookError);
  const exists = async (id: string) => (await deps.queues.list()).some((queue) => queue.id === id);

  api.get(
    '/api/queues',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags,
        description: 'Every queue, the highest priority first.',
        response: { 200: Type.Array(QueueSchema) },
      },
    },
    async () => deps.queues.list(),
  );

  api.post(
    '/api/queues',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Adds a queue after all others, with no printers. `partsOrder` is `balanced_kits` when left ' +
          'out. 400 `unknown_customer` for a customer that does not exist.',
        body: Type.Object({
          name: Type.String({ minLength: 1, maxLength: 100 }),
          partsOrder: Type.Optional(PartsOrderSchema),
          customerId: Type.Optional(CustomerId),
        }),
        response: { 201: QueueSchema, 400: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        const created = await deps.queues.create(request.body);
        await announce([created.id]);
        return reply.code(201).send(created);
      } catch (error) {
        if (error instanceof QueueRuleError) {
          return sendQueueRuleError(reply, error, { status: 400, code: 'unknown_customer' });
        }
        throw error;
      }
    },
  );

  // Registered with the other `/api/queues/...` routes; `order` is a literal, so it never reads as an id.
  api.put(
    '/api/queues/order',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Gives the queues the priorities 1 to n in the order of `ids`, which must name every queue ' +
          'exactly once (400 `order_mismatch`). Answers every queue in the new order.',
        body: Type.Object(
          { ids: Type.Array(Id, { maxItems: MAX_IDS }) },
          { additionalProperties: false },
        ),
        response: { 200: Type.Array(QueueSchema), 400: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        const queues = await deps.queues.reorder(request.body.ids);
        await announce(queues.map((queue) => queue.id));
        return queues;
      } catch (error) {
        if (error instanceof QueueRuleError) {
          return sendQueueRuleError(reply, error, { status: 404, code: 'queue_not_found' });
        }
        throw error;
      }
    },
  );

  api.patch(
    '/api/queues/:id',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Changes a queue; fields left out stay. The priority changes through `PUT /api/queues/order`, ' +
          'the printers through `PUT /api/queues/{id}/printers`. 400 `unknown_customer` for a customer ' +
          'that does not exist.',
        params: IdParams,
        body: Type.Object({
          name: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
          partsOrder: Type.Optional(PartsOrderSchema),
          customerId: Type.Optional(CustomerId),
        }),
        response: { 200: QueueSchema, 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      if (!(await exists(id))) return reply.code(404).send(NotFound);
      try {
        const changed = await deps.queues.update(id, request.body);
        await announce([id]);
        return changed;
      } catch (error) {
        if (error instanceof QueueRuleError) {
          // The queue was there a moment ago; if it still is, the customer is the one missing.
          const gone = !(await exists(id));
          return sendQueueRuleError(
            reply,
            error,
            gone
              ? { status: 404, code: 'queue_not_found' }
              : { status: 400, code: 'unknown_customer' },
          );
        }
        throw error;
      }
    },
  );

  api.delete(
    '/api/queues/:id',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Removes a queue after moving all its orders, finished ones too, to the queue `moveTo`. The ' +
          'queue’s printers stop serving it and the priorities close the gap. 409 `last_queue` for the ' +
          'only queue, 409 `same_queue` when `moveTo` is the queue itself, 400 `unknown_queue` when ' +
          '`moveTo` does not exist. The moved orders raise `order_changed`.',
        params: IdParams,
        querystring: Type.Object({ moveTo: Id }),
        response: { 204: Type.Null(), 400: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const { moveTo } = request.query;
      const before = await deps.queues.list();
      if (!before.some((queue) => queue.id === id)) return reply.code(404).send(NotFound);
      try {
        const moved = await deps.queues.remove(id, moveTo);
        await announce(before.map((queue) => queue.id));
        for (const orderId of moved) {
          await callSafely(deps.hooks.orderChanged, { orderId }, deps.onHookError);
        }
        return reply.code(204).send(null);
      } catch (error) {
        if (error instanceof QueueRuleError) {
          const gone = !(await exists(id));
          return sendQueueRuleError(
            reply,
            error,
            gone
              ? { status: 404, code: 'queue_not_found' }
              : { status: 400, code: 'unknown_queue' },
          );
        }
        throw error;
      }
    },
  );

  api.put(
    '/api/queues/:id/printers',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Sets the printers that serve a queue, replacing the list. An archived printer that is not in ' +
          'the list keeps its place. 400 `unknown_printer` for a printer that does not exist; an archived ' +
          'one may be listed. Answers the queue.',
        params: IdParams,
        body: Type.Object(
          { printerIds: Type.Array(Id, { maxItems: MAX_IDS }) },
          { additionalProperties: false },
        ),
        response: { 200: QueueSchema, 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      if (!(await exists(id))) return reply.code(404).send(NotFound);
      try {
        await deps.queues.setPrinters(id, request.body.printerIds);
      } catch (error) {
        if (error instanceof QueueRuleError) {
          const gone = !(await exists(id));
          return sendQueueRuleError(
            reply,
            error,
            gone
              ? { status: 404, code: 'queue_not_found' }
              : { status: 400, code: 'unknown_printer' },
          );
        }
        throw error;
      }
      await announce([id]);
      const queue = (await deps.queues.list()).find((candidate) => candidate.id === id);
      if (queue === undefined) return reply.code(404).send(NotFound);
      return queue;
    },
  );

  api.put(
    '/api/printers/:id/queues',
    {
      config: manage,
      schema: {
        tags: ['printers', 'queues'],
        description:
          'Sets the queues a printer serves, replacing the list; an empty list serves none. 400 ' +
          '`unknown_queue` for a queue that does not exist. Answers the queues the printer serves.',
        params: IdParams,
        body: Type.Object(
          { queueIds: Type.Array(Id, { maxItems: MAX_IDS }) },
          { additionalProperties: false },
        ),
        response: { 200: Type.Array(QueueSchema), 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      if ((await deps.printers.get(id)) === null) {
        return reply.code(404).send(fail('printer_not_found', 'No such printer'));
      }
      const before = await deps.queues.list();
      try {
        await deps.queues.setServing(id, request.body.queueIds);
      } catch (error) {
        if (error instanceof QueueRuleError) {
          return sendQueueRuleError(reply, error, { status: 400, code: 'unknown_queue' });
        }
        throw error;
      }
      const after = await deps.queues.list();
      await announce([
        ...before.filter((queue) => queue.printerIds.includes(id)).map((queue) => queue.id),
        ...request.body.queueIds,
      ]);
      return after.filter((queue) => queue.printerIds.includes(id));
    },
  );
}
