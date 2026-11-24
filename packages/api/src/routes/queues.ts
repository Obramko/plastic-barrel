import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  callSafely,
  type FarmHooks,
  type Queue,
  type QueueOwner,
  QueueRuleError,
} from '@plastic-barrel/core';
import type { QueueRepository } from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import type { Permission } from '../permissions.ts';
import type { QueueOutlook } from '../queue-outlook.ts';
import { ErrorBody, IdParams } from '../schemas.ts';

const Id = Type.String({ format: 'uuid' });

const Ends = Type.Union([Type.Literal('any'), Type.Literal('here'), Type.Literal('away')], {
  description:
    'When a plate of the queue may end (scheduler rethink spec 6.3): `any`, `here` (while someone is at the location) or `away` (after today’s presence ends).',
});

const Owner = Type.Object({
  kind: Type.Union([Type.Literal('location'), Type.Literal('printer')]),
  id: Id,
});

export const ColourRuleSchema = Type.Object({
  roleId: Id,
  materials: Type.Union([
    Type.Array(Type.String({ minLength: 1, maxLength: 60 }), { maxItems: 20 }),
    Type.Null(),
  ]),
  mode: Type.Union([
    Type.Literal('any'),
    Type.Literal('named'),
    Type.Literal('hex'),
    Type.Literal('filament'),
  ]),
  values: Type.Array(Type.String({ minLength: 1, maxLength: 60 }), { maxItems: 100 }),
  mixing: Type.Boolean(),
});

const Count = Type.Integer({ minimum: 1, maximum: 1_000_000 });

const Progress = Type.Object({
  target: Type.Integer(),
  made: Type.Integer(),
  printing: Type.Integer(),
  left: Type.Integer(),
});

export const QueueRowSchema = Type.Object({
  id: Id,
  queueId: Id,
  orderId: Type.Union([Id, Type.Null()], {
    description: 'The order the row prints for; null for a row by hand.',
  }),
  group: Type.Integer({
    description: 'Rows with the same number have equal priority; 1 to n with no gaps, 1 first.',
  }),
  position: Type.Integer({ description: 'The order of the rows within the group, 0 first.' }),
  plateIds: Type.Array(Id, { description: 'The plates of the row, the preferred first.' }),
  targets: Type.Record(Type.String(), Type.Integer(), { description: 'The target by part id.' }),
  rules: Type.Record(Type.String(), Type.Array(ColourRuleSchema), {
    description: 'Colour rules by part id.',
  }),
  progress: Type.Record(Type.String(), Progress, {
    description: 'Made, printing and left of each part, read from the row’s runs.',
  }),
  done: Type.Boolean({ description: 'The target is made and nothing of the row prints.' }),
});

export const QueueSchema = Type.Object({
  id: Id,
  owner: Owner,
  preset: Type.Union([
    Type.Literal('manual'),
    Type.Literal('day'),
    Type.Literal('night'),
    Type.Literal('rest'),
    Type.Null(),
  ]),
  name: Type.Union([Type.String(), Type.Null()], {
    description: 'The name a person gave; null shows the preset’s name in the reader’s language.',
  }),
  position: Type.Integer({ description: '0 for Manual, then 1 to n.' }),
  ends: Ends,
  spoolLasts: Type.Boolean(),
  rows: Type.Array(QueueRowSchema, { description: 'Active rows by group, then done rows.' }),
  end: Type.Optional(
    Type.Union(
      [
        Type.Object({
          at: Type.Union([Type.String({ format: 'date-time' }), Type.Null()], {
            description:
              'When the last plate is about done; null beyond the presence that is known.',
          }),
          printS: Type.Number({ description: 'Printing its rows still need, on one printer.' }),
          plates: Type.Integer(),
          nights: Type.Optional(Type.Integer()),
        }),
        Type.Null(),
      ],
      {
        description:
          'The rough end of the queue (scheduler rethink spec 14.1a); null when it has nothing to print. Lists carry it; a single queue changed leaves it out.',
      },
    ),
  ),
});

export const GroupChoiceSchema = Type.Union(
  [
    Type.Object({ join: Type.Integer({ minimum: 1 }) }),
    Type.Object({ newAt: Type.Integer({ minimum: 1 }) }),
  ],
  {
    description:
      'An existing group to join, or a new group at a place: `newAt` 1 for first, n + 1 for last.',
  },
);

const RowBody = Type.Object({
  orderId: Type.Optional(Type.Union([Id, Type.Null()])),
  plateIds: Type.Array(Id, { minItems: 1, maxItems: 20 }),
  targets: Type.Record(Type.String({ format: 'uuid' }), Count, { maxProperties: 50 }),
  rules: Type.Record(
    Type.String({ format: 'uuid' }),
    Type.Array(ColourRuleSchema, { maxItems: 50 }),
    {
      maxProperties: 50,
    },
  ),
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

const RULE_STATUS: Record<QueueRuleError['code'], number> = {
  not_found: 404,
  manual_fixed: 409,
  order_mismatch: 400,
  no_variant: 400,
  mixed_parts: 400,
  no_target: 400,
  no_name: 400,
};

function sendRuleError(reply: FastifyReply, error: QueueRuleError): FastifyReply {
  const code = error.code === 'not_found' ? 'queue_not_found' : error.code;
  return reply.code(RULE_STATUS[error.code]).send(fail(code, error.message));
}

/**
 * Who may change what (scheduler rethink spec 11.4a): a location's queues need `queues.manage`, its
 * rows `queues.rows`; a printer's queues and rows also take `prints.start`, since the person who
 * starts prints on a printer lays out its own queues.
 */
export function may(
  request: FastifyRequest,
  owner: QueueOwner,
  what: 'structure' | 'rows',
): boolean {
  const has = (permission: Permission) => request.principal?.permissions.has(permission) ?? false;
  const own = what === 'structure' ? has('queues.manage') : has('queues.rows');
  return own || (owner.kind === 'printer' && has('prints.start'));
}

const STRUCTURE: readonly Permission[] = ['queues.manage', 'prints.start'];
const ROWS: readonly Permission[] = ['queues.rows', 'prints.start'];

/**
 * Queues on locations and printers and their rows (scheduler rethink spec 4, 5, 6, 11.4a).
 * `queues.view` reads them.
 */
export function queueRoutes(
  app: FastifyInstance,
  deps: {
    queues: QueueRepository;
    outlook: Pick<QueueOutlook, 'ends' | 'nextRow'>;
    hooks: FarmHooks;
    onHookError: (error: unknown, tap: string) => void;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['queues'];
  const announce = (ids: Iterable<string>) => announceQueues(deps.hooks, ids, deps.onHookError);
  const forbidden = (reply: FastifyReply) =>
    reply.code(403).send(fail('missing_permission', 'Missing permission for this queue'));

  /** Runs `work`, answering a refused rule with its code. */
  async function guarded<T>(
    reply: FastifyReply,
    work: () => Promise<T>,
  ): Promise<T | FastifyReply> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof QueueRuleError) return sendRuleError(reply, error);
      throw error;
    }
  }

  /** Queues with their rough ends, as the lists answer them. */
  const withEnds = async (queues: Queue[], locationId: string) => {
    const ends = await deps.outlook.ends(queues, locationId);
    return queues.map((queue) => {
      const end = ends.get(queue.id);
      return {
        ...queue,
        end:
          end === undefined || end.plates === 0
            ? null
            : { ...end, at: end.at?.toISOString() ?? null },
      };
    });
  };

  const queueOf = async (id: string): Promise<Queue | null> => {
    try {
      return await deps.queues.get(id);
    } catch (error) {
      if (error instanceof QueueRuleError) return null;
      throw error;
    }
  };

  api.get(
    '/api/locations/:id/queues',
    {
      config: { permission: 'queues.view' },
      schema: {
        tags,
        description: 'The queues of a location in their order, Manual first, with their rows.',
        params: IdParams,
        response: { 200: Type.Array(QueueSchema) },
      },
    },
    async (request) =>
      withEnds(
        await deps.queues.list({ kind: 'location', id: request.params.id }),
        request.params.id,
      ),
  );

  api.get(
    '/api/printers/:id/queues',
    {
      config: { permission: 'queues.view' },
      schema: {
        tags,
        description:
          'A printer’s own queues and its location’s, in the order it walks them, and its tick "only its own queues" (spec 4.5). 404 `printer_not_found`.',
        params: IdParams,
        response: {
          200: Type.Object({
            locationId: Id,
            ownOnly: Type.Boolean(),
            own: Type.Array(QueueSchema),
            location: Type.Array(QueueSchema),
          }),
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      try {
        const walk = await deps.queues.forPrinter(request.params.id);
        return {
          ...walk,
          own: await withEnds(walk.own, walk.locationId),
          location: await withEnds(walk.location, walk.locationId),
        };
      } catch (error) {
        if (error instanceof QueueRuleError) {
          return reply.code(404).send(fail('printer_not_found', 'No such printer'));
        }
        throw error;
      }
    },
  );

  api.get(
    '/api/printers/:id/next-row',
    {
      config: { permission: ['queues.view', 'prints.start'] },
      schema: {
        tags,
        description:
          'The first row the printer would take from its queues (scheduler rethink spec 10.2, stage 4): the queue, row, plate and version, when it would end, and the queues passed over with why (`empty`, `no_fit`, `conditions`). `next` is null when nothing fits. 404 `printer_not_found`.',
        params: IdParams,
        response: {
          200: Type.Object({
            next: Type.Union([
              Type.Object({
                queueId: Id,
                rowId: Id,
                plateId: Id,
                versionId: Id,
                group: Type.Integer(),
                endsAt: Type.String({ format: 'date-time' }),
              }),
              Type.Null(),
            ]),
            passedOver: Type.Array(
              Type.Object({
                queueId: Id,
                why: Type.Union([
                  Type.Literal('empty'),
                  Type.Literal('no_fit'),
                  Type.Literal('conditions'),
                ]),
              }),
            ),
            presenceEnd: Type.Union([Type.String({ format: 'date-time' }), Type.Null()], {
              description: 'When today’s presence at the printer’s location ends; null for none.',
            }),
          }),
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const answer = await deps.outlook.nextRow(request.params.id);
      if (answer === null)
        return reply.code(404).send(fail('printer_not_found', 'No such printer'));
      const { next } = answer;
      return {
        next:
          next === null
            ? null
            : {
                queueId: next.queueId,
                rowId: next.rowId,
                plateId: next.plateId,
                versionId: next.versionId,
                group: next.group,
                endsAt: next.endsAt.toISOString(),
              },
        passedOver: answer.passedOver,
        presenceEnd: answer.presenceEnd?.toISOString() ?? null,
      };
    },
  );

  api.put(
    '/api/printers/:id/own-queues-only',
    {
      config: { permission: STRUCTURE },
      schema: {
        tags,
        description:
          'Sets the tick "only its own queues": the printer takes nothing from its location’s queues.',
        params: IdParams,
        body: Type.Object({ on: Type.Boolean() }),
        response: { 204: Type.Null(), 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if (!may(request, { kind: 'printer', id: request.params.id }, 'structure')) {
        return forbidden(reply);
      }
      const done = await guarded(reply, () =>
        deps.queues.setOwnOnly(request.params.id, request.body.on),
      );
      if (done !== undefined) return done;
      const own = await deps.queues.list({ kind: 'printer', id: request.params.id });
      await announce(own.map((queue) => queue.id));
      return reply.code(204).send(null);
    },
  );

  api.post(
    '/api/queues',
    {
      config: { permission: STRUCTURE },
      schema: {
        tags,
        description: 'Adds a queue to a location or a printer, after its others.',
        body: Type.Object({
          owner: Owner,
          name: Type.String({ minLength: 1, maxLength: 80 }),
          ends: Type.Optional(Ends),
          spoolLasts: Type.Optional(Type.Boolean()),
        }),
        response: { 201: QueueSchema, 400: ErrorBody, 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { owner, ...input } = request.body;
      if (!may(request, owner, 'structure')) return forbidden(reply);
      const created = await guarded(reply, () => deps.queues.create(owner, input));
      if (!('id' in created)) return created;
      await announce([created.id]);
      return reply.code(201).send(created);
    },
  );

  api.patch(
    '/api/queues/:id',
    {
      config: { permission: STRUCTURE },
      schema: {
        tags,
        description:
          'Renames a queue or changes its conditions. 409 `manual_fixed` for the Manual queue.',
        params: IdParams,
        body: Type.Object({
          name: Type.Optional(Type.Union([Type.String({ maxLength: 80 }), Type.Null()])),
          ends: Type.Optional(Ends),
          spoolLasts: Type.Optional(Type.Boolean()),
        }),
        response: {
          200: QueueSchema,
          400: ErrorBody,
          403: ErrorBody,
          404: ErrorBody,
          409: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const queue = await queueOf(request.params.id);
      if (queue === null) return reply.code(404).send(fail('queue_not_found', 'No such queue'));
      if (!may(request, queue.owner, 'structure')) return forbidden(reply);
      const changed = await guarded(reply, () => deps.queues.update(queue.id, request.body));
      if (!('id' in changed)) return changed;
      await announce([queue.id]);
      return changed;
    },
  );

  api.delete(
    '/api/queues/:id',
    {
      config: { permission: STRUCTURE },
      schema: {
        tags,
        description: 'Deletes a queue and its rows. 409 `manual_fixed` for the Manual queue.',
        params: IdParams,
        response: { 204: Type.Null(), 403: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const queue = await queueOf(request.params.id);
      if (queue === null) return reply.code(404).send(fail('queue_not_found', 'No such queue'));
      if (!may(request, queue.owner, 'structure')) return forbidden(reply);
      const done = await guarded(reply, () => deps.queues.remove(queue.id));
      if (done !== undefined) return done;
      await announce([queue.id]);
      return reply.code(204).send(null);
    },
  );

  api.put(
    '/api/queues/order',
    {
      config: { permission: STRUCTURE },
      schema: {
        tags,
        description:
          'Orders the queues of a location or a printer: `ids` names each of them but Manual once; Manual stays first.',
        body: Type.Object({ owner: Owner, ids: Type.Array(Id, { maxItems: 100 }) }),
        response: { 200: Type.Array(QueueSchema), 400: ErrorBody, 403: ErrorBody },
      },
    },
    async (request, reply) => {
      if (!may(request, request.body.owner, 'structure')) return forbidden(reply);
      const queues = await guarded(reply, () =>
        deps.queues.reorder(request.body.owner, request.body.ids),
      );
      if (!Array.isArray(queues)) return queues;
      await announce(queues.map((queue) => queue.id));
      return queues;
    },
  );

  api.post(
    '/api/queues/:id/rows',
    {
      config: { permission: ROWS },
      schema: {
        tags,
        description:
          'Adds a row to a queue in a group (spec 5). 400 `no_variant`, `no_target` or `mixed_parts` when the plates and targets do not make one row.',
        params: IdParams,
        body: Type.Object({ ...RowBody.properties, group: GroupChoiceSchema }),
        response: { 201: QueueRowSchema, 400: ErrorBody, 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const queue = await queueOf(request.params.id);
      if (queue === null) return reply.code(404).send(fail('queue_not_found', 'No such queue'));
      if (!may(request, queue.owner, 'rows')) return forbidden(reply);
      const { group, ...input } = request.body;
      const row = await guarded(reply, () => deps.queues.addRow(queue.id, input, group));
      if (!('id' in row)) return row;
      await announce([queue.id]);
      return reply.code(201).send(row);
    },
  );

  /** The queue a row stands in, or a 404 sent. */
  async function rowQueue(reply: FastifyReply, rowId: string): Promise<Queue | null> {
    try {
      const row = await deps.queues.row(rowId);
      return await deps.queues.get(row.queueId);
    } catch (error) {
      if (error instanceof QueueRuleError) {
        reply.code(404).send(fail('row_not_found', 'No such row'));
        return null;
      }
      throw error;
    }
  }

  api.patch(
    '/api/queue-rows/:id',
    {
      config: { permission: ROWS },
      schema: {
        tags,
        description: 'Changes a row’s plates, targets or colour rules.',
        params: IdParams,
        body: Type.Partial(Type.Omit(RowBody, ['orderId'])),
        response: { 200: QueueRowSchema, 400: ErrorBody, 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const queue = await rowQueue(reply, request.params.id);
      if (queue === null) return reply;
      if (!may(request, queue.owner, 'rows')) return forbidden(reply);
      const row = await guarded(reply, () =>
        deps.queues.updateRow(request.params.id, request.body),
      );
      if (!('id' in row)) return row;
      await announce([queue.id]);
      return row;
    },
  );

  api.put(
    '/api/queue-rows/:id/place',
    {
      config: { permission: ROWS },
      schema: {
        tags,
        description:
          'Moves a row into a group, to a place in it, or into another queue the person may lay out.',
        params: IdParams,
        body: Type.Object({
          queueId: Type.Optional(Id),
          group: GroupChoiceSchema,
          index: Type.Optional(Type.Integer({ minimum: 0 })),
        }),
        response: { 200: QueueRowSchema, 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const queue = await rowQueue(reply, request.params.id);
      if (queue === null) return reply;
      const target =
        request.body.queueId === undefined ? queue : await queueOf(request.body.queueId);
      if (target === null) return reply.code(404).send(fail('queue_not_found', 'No such queue'));
      if (!may(request, queue.owner, 'rows') || !may(request, target.owner, 'rows')) {
        return forbidden(reply);
      }
      const row = await guarded(reply, () => deps.queues.placeRow(request.params.id, request.body));
      if (!('id' in row)) return row;
      await announce([queue.id, target.id]);
      return row;
    },
  );

  api.delete(
    '/api/queue-rows/:id',
    {
      config: { permission: ROWS },
      schema: {
        tags,
        description: 'Removes a row. Its runs keep the order they printed for.',
        params: IdParams,
        response: { 204: Type.Null(), 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const queue = await rowQueue(reply, request.params.id);
      if (queue === null) return reply;
      if (!may(request, queue.owner, 'rows')) return forbidden(reply);
      await deps.queues.removeRow(request.params.id);
      await announce([queue.id]);
      return reply.code(204).send(null);
    },
  );
}
