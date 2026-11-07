import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  BookRuleError,
  type Clock,
  type FarmHooks,
  have,
  type OrderBook,
  type OrderPart,
  type RunningWork,
  remaining,
} from '@plastic-barrel/core';
import type {
  OrderBookStore,
  OrderRepository,
  OrderWithBatches,
  SettingsRepository,
  Touched,
} from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { announceTouched } from '../order-events.ts';
import { DisplayName, ErrorBody, IdParams } from '../schemas.ts';
import { sendBookRuleError } from './book-rules.ts';

const Margin = Type.Union([
  Type.Object({
    kind: Type.Union([Type.Literal('percent'), Type.Literal('count')]),
    value: Type.Integer({ minimum: 0, maximum: 10_000 }),
  }),
  Type.Null(),
]);

const RuleSchema = Type.Object({
  roleId: Type.String({ format: 'uuid', description: 'The colour of the part the rule is for.' }),
  materials: Type.Optional(
    Type.Union(
      [Type.Array(Type.String({ minLength: 1, maxLength: 60 }), { maxItems: 20 }), Type.Null()],
      {
        description:
          'Required: one or more materials, or null for "Any material" (400 `materials_required` when missing or empty). The `filament` mode stores none.',
      },
    ),
  ),
  mode: Type.Union([
    Type.Literal('any'),
    Type.Literal('named'),
    Type.Literal('hex'),
    Type.Literal('filament'),
  ]),
  values: Type.Array(Type.String({ minLength: 1, maxLength: 60 }), { maxItems: 100 }),
  mixing: Type.Boolean(),
});

const PartSchema = Type.Object({
  partId: Type.String({ format: 'uuid' }),
  margin: Margin,
  rules: Type.Array(RuleSchema, { maxItems: 50 }),
});

const Target = Type.Union([
  Type.Object({
    kind: Type.Literal('product'),
    productId: Type.String({ format: 'uuid' }),
    kits: Type.Integer({ minimum: 1, maximum: 1_000_000 }),
  }),
  Type.Object({
    kind: Type.Literal('part'),
    partId: Type.String({ format: 'uuid' }),
    count: Type.Integer({ minimum: 1, maximum: 1_000_000 }),
  }),
]);

const OrderSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.String(),
  queueId: Type.String({ format: 'uuid' }),
  priority: Type.Integer(),
  deadline: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
  customerId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
  target: Target,
  batchSize: Type.Integer(),
  state: Type.Union([
    Type.Literal('active'),
    Type.Literal('paused'),
    Type.Literal('done'),
    Type.Literal('cancelled'),
  ]),
  parts: Type.Array(
    Type.Object({
      partId: Type.String({ format: 'uuid' }),
      margin: Margin,
      rules: Type.Array(
        Type.Object({
          roleId: Type.String(),
          materials: Type.Union([Type.Array(Type.String()), Type.Null()]),
          mode: Type.String(),
          values: Type.Array(Type.String()),
          mixing: Type.Boolean(),
        }),
      ),
    }),
  ),
  createdAt: Type.String({ format: 'date-time' }),
  batches: Type.Array(
    Type.Object({
      id: Type.String({ format: 'uuid' }),
      number: Type.Integer(),
      quantity: Type.Integer(),
      state: Type.Union([Type.Literal('open'), Type.Literal('complete'), Type.Literal('closed')]),
      parts: Type.Array(
        Type.Object({
          partId: Type.String({ format: 'uuid' }),
          required: Type.Integer(),
          margin: Type.Integer({ description: 'The spare parts printed on top.' }),
          have: Type.Integer({ description: 'Good parts the batch holds.' }),
          running: Type.Integer({ description: 'Parts running prints will deliver to it.' }),
          remaining: Type.Integer({
            description: 'max(0, required + margin − have − running) while open.',
          }),
        }),
      ),
    }),
  ),
  demand: Type.Record(Type.String(), Type.Integer(), {
    description:
      'Parts still to print per part: the sum of remaining over the open batches; empty unless active.',
  }),
});

const OrderSettings = Type.Object({
  deadlineWarningLeadH: Type.Optional(
    Type.Union([Type.Integer({ minimum: 1, maximum: 168 }), Type.Null()]),
  ),
  deadlineMarginPct: Type.Optional(
    Type.Union([Type.Integer({ minimum: 0, maximum: 80 }), Type.Null()]),
  ),
  colourMatchDeltaE: Type.Optional(
    Type.Union([Type.Number({ minimum: 0.5, maximum: 30, multipleOf: 0.5 }), Type.Null()]),
  ),
});

type RuleBody = {
  roleId: string;
  materials?: string[] | null;
  mode: 'any' | 'named' | 'hex' | 'filament';
  values: string[];
  mixing: boolean;
};

/** The rules as the order book takes them, or the refusal of a rule without materials (R31). */
function partsIn(
  parts: Array<{ partId: string; margin: OrderPart['margin']; rules: RuleBody[] }>,
): OrderPart[] | null {
  const missing = parts.some((part) =>
    part.rules.some(
      (rule) =>
        rule.mode !== 'filament' && (rule.materials === undefined || rule.materials?.length === 0),
    ),
  );
  if (missing) return null;
  return parts.map((part) => ({
    partId: part.partId,
    margin: part.margin,
    rules: part.rules.map((rule) => ({
      roleId: rule.roleId,
      materials: rule.mode === 'filament' ? null : (rule.materials ?? null),
      mode: rule.mode,
      values: rule.values,
      mixing: rule.mixing,
    })),
  }));
}

/** The order's own values of the three settings an order holds (M2a spec 2.6). */
function orderSettingsOf(values: object) {
  const own = values as Partial<
    Record<'deadlineWarningLeadH' | 'deadlineMarginPct' | 'colourMatchDeltaE', number>
  >;
  return {
    ...(own.deadlineWarningLeadH === undefined
      ? {}
      : { deadlineWarningLeadH: own.deadlineWarningLeadH }),
    ...(own.deadlineMarginPct === undefined ? {} : { deadlineMarginPct: own.deadlineMarginPct }),
    ...(own.colourMatchDeltaE === undefined ? {} : { colourMatchDeltaE: own.colourMatchDeltaE }),
  };
}

const MATERIALS_REQUIRED = fail(
  'materials_required',
  'Every colour rule needs its materials: one or more, or null for any material',
);

export interface OrderRouteDeps {
  orders: OrderRepository;
  settingsRepository: SettingsRepository;
  hooks: FarmHooks;
  running: RunningWork;
  bookStore: OrderBookStore;
  clock: Clock;
  onHookError: (error: unknown, tap: string) => void;
}

/**
 * Orders and their batches (M2a spec 2.6, 2.7, 3.5, 3.6). Everyone signed in reads them;
 * `orders.manage` creates, changes, pauses, resumes and cancels them and sets their own settings;
 * `batches.close` closes a batch.
 */
export function orderRoutes(app: FastifyInstance, deps: OrderRouteDeps): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['orders'];
  const manage = { permission: 'orders.manage' } as const;

  async function view(order: OrderWithBatches) {
    const book = await deps.bookStore.read();
    const running = await deps.running.forBatches(order.batches.map((b) => b.id));
    return orderOut(order, book, running);
  }

  function orderOut(
    order: OrderWithBatches,
    book: OrderBook,
    running: Map<string, Record<string, number>>,
  ) {
    const demand: Record<string, number> = {};
    const batches = order.batches.map((batch) => ({
      id: batch.id,
      number: batch.number,
      quantity: batch.quantity,
      state: batch.state,
      parts: batch.parts.map((part) => {
        const left = remaining(book, running, batch.id, part.partId);
        if (order.state === 'active') demand[part.partId] = (demand[part.partId] ?? 0) + left;
        return {
          partId: part.partId,
          required: part.required,
          margin: part.margin,
          have: have(book, batch.id, part.partId),
          running: running.get(batch.id)?.[part.partId] ?? 0,
          remaining: left,
        };
      }),
    }));
    return {
      id: order.id,
      name: order.name,
      queueId: order.queueId,
      priority: order.priority,
      deadline: order.deadline?.toISOString() ?? null,
      customerId: order.customerId,
      target: order.target,
      batchSize: order.batchSize,
      state: order.state,
      parts: order.parts,
      createdAt: order.createdAt.toISOString(),
      batches,
      demand,
    };
  }

  async function finish(reply: FastifyReply, id: string, touched: Touched) {
    await announceTouched(deps.hooks, touched, deps.onHookError);
    const order = await deps.orders.get(id);
    if (order === null) return reply.code(404).send(fail('order_not_found', 'No such order'));
    return view(order);
  }

  async function guarded<T>(
    reply: FastifyReply,
    notFound: 'order_not_found' | 'batch_not_found',
    work: () => Promise<T>,
  ) {
    try {
      return await work();
    } catch (error) {
      if (error instanceof BookRuleError) return sendBookRuleError(reply, error, notFound);
      throw error;
    }
  }

  const actorOf = (request: { principal: { userId: string } | null }) => ({
    userId: request.principal?.userId ?? null,
  });

  api.get(
    '/api/orders',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags,
        description:
          'Orders, oldest first, with their batches and demand; `state` keeps one state.',
        querystring: Type.Object({
          state: Type.Optional(
            Type.Union([
              Type.Literal('active'),
              Type.Literal('paused'),
              Type.Literal('done'),
              Type.Literal('cancelled'),
            ]),
          ),
        }),
        response: { 200: Type.Array(OrderSchema) },
      },
    },
    async (request) => {
      const orders = await deps.orders.list(
        request.query.state === undefined ? {} : { state: request.query.state },
      );
      const book = await deps.bookStore.read();
      const running = await deps.running.forBatches(
        orders.flatMap((order) => order.batches.map((b) => b.id)),
      );
      return orders.map((order) => orderOut(order, book, running));
    },
  );

  api.post(
    '/api/orders',
    {
      config: manage,
      schema: {
        tags,
        description:
          "Creates an order and opens its first batch, which takes matching free stock (M2a spec 3.2, 3.3). It takes its product's customer unless `customerId` is sent; an archived product or part answers 400 `archived_target`. Each colour rule needs its materials (400 `materials_required`).",
        body: Type.Object({
          name: DisplayName,
          queueId: Type.Optional(Type.String({ format: 'uuid' })),
          priority: Type.Integer({ minimum: 1, maximum: 1000 }),
          deadline: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
          customerId: Type.Optional(Type.Union([Type.String({ format: 'uuid' }), Type.Null()])),
          target: Target,
          batchSize: Type.Integer({ minimum: 1, maximum: 1_000_000 }),
          parts: Type.Array(PartSchema, { maxItems: 200 }),
        }),
        response: { 201: OrderSchema, 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const parts = partsIn(request.body.parts);
      if (parts === null) return reply.code(400).send(MATERIALS_REQUIRED);
      const body = request.body;
      return guarded(reply, 'order_not_found', async () => {
        const { order, touched } = await deps.orders.create(
          {
            name: body.name,
            ...(body.queueId === undefined ? {} : { queueId: body.queueId }),
            priority: body.priority,
            deadline: body.deadline === null ? null : new Date(body.deadline),
            ...(body.customerId === undefined ? {} : { customerId: body.customerId }),
            target: body.target,
            batchSize: body.batchSize,
            parts,
          },
          actorOf(request),
        );
        await announceTouched(deps.hooks, touched, deps.onHookError);
        return reply.code(201).send(await view(order));
      });
    },
  );

  api.get(
    '/api/orders/:id',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags,
        description:
          'An order with its batches: per part required, margin, have, running and remaining; and its demand.',
        params: IdParams,
        response: { 200: OrderSchema, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const order = await deps.orders.get(request.params.id);
      if (order === null) return reply.code(404).send(fail('order_not_found', 'No such order'));
      return view(order);
    },
  );

  api.patch(
    '/api/orders/:id',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Changes an order (M2a spec 3.6); fields left out stay. `parts` replaces the margins and colour rules and releases held stock that stops matching. The quantity cannot go below the closed batches (409 `below_closed`); a new batch size applies to batches not opened yet.',
        params: IdParams,
        body: Type.Object({
          name: Type.Optional(DisplayName),
          priority: Type.Optional(Type.Integer({ minimum: 1, maximum: 1000 })),
          deadline: Type.Optional(Type.Union([Type.String({ format: 'date-time' }), Type.Null()])),
          queueId: Type.Optional(Type.String({ format: 'uuid' })),
          customerId: Type.Optional(Type.Union([Type.String({ format: 'uuid' }), Type.Null()])),
          quantity: Type.Optional(Type.Integer({ minimum: 1, maximum: 1_000_000 })),
          batchSize: Type.Optional(Type.Integer({ minimum: 1, maximum: 1_000_000 })),
          parts: Type.Optional(Type.Array(PartSchema, { maxItems: 200 })),
        }),
        response: { 200: OrderSchema, 400: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const { parts: rawParts, deadline, ...rest } = request.body;
      const parts = rawParts === undefined ? undefined : partsIn(rawParts);
      if (parts === null) return reply.code(400).send(MATERIALS_REQUIRED);
      return guarded(reply, 'order_not_found', async () => {
        const touched = await deps.orders.update(
          request.params.id,
          {
            ...rest,
            ...(deadline === undefined
              ? {}
              : { deadline: deadline === null ? null : new Date(deadline) }),
            ...(parts === undefined ? {} : { parts }),
          },
          actorOf(request),
        );
        return finish(reply, request.params.id, touched);
      });
    },
  );

  for (const [action, description] of [
    ['pause', 'Pauses an active order: it keeps its batches and stock and asks for nothing.'],
    ['resume', 'Resumes a paused order.'],
    [
      'cancel',
      'Cancels an order: the lots of its open and complete batches go back to free stock; running prints are not stopped.',
    ],
  ] as const) {
    api.post(
      `/api/orders/:id/${action}`,
      {
        config: manage,
        schema: {
          tags,
          description: `${description} 409 \`order_not_active\` when the order is not in a state that allows it.`,
          params: IdParams,
          response: { 200: OrderSchema, 404: ErrorBody, 409: ErrorBody },
        },
      },
      async (request, reply) =>
        guarded(reply, 'order_not_found', async () => {
          const actor = actorOf(request);
          const touched =
            action === 'cancel'
              ? await deps.orders.cancel(request.params.id, actor)
              : await deps.orders.setPaused(request.params.id, action === 'pause', actor);
          return finish(reply, request.params.id, touched);
        }),
    );
  }

  api.get(
    '/api/orders/:id/settings',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags,
        description:
          "The order's own values of `deadlineWarningLeadH`, `deadlineMarginPct` and `colourMatchDeltaE`; a missing one follows the farm.",
        params: IdParams,
        response: { 200: OrderSettings, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if ((await deps.orders.get(request.params.id)) === null) {
        return reply.code(404).send(fail('order_not_found', 'No such order'));
      }
      return orderSettingsOf(await deps.settingsRepository.overrides('order', request.params.id));
    },
  );

  api.put(
    '/api/orders/:id/settings',
    {
      config: manage,
      schema: {
        tags,
        description:
          "Sets the order's own values; null clears one so the farm's applies. Held lots the new values refuse, such as under a tighter `colourMatchDeltaE`, go back to free stock.",
        params: IdParams,
        body: OrderSettings,
        response: { 200: OrderSettings, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if ((await deps.orders.get(request.params.id)) === null) {
        return reply.code(404).send(fail('order_not_found', 'No such order'));
      }
      const touched = await deps.orders.setSettings(
        request.params.id,
        request.body,
        actorOf(request),
      );
      await announceTouched(deps.hooks, touched, deps.onHookError);
      return orderSettingsOf(await deps.settingsRepository.overrides('order', request.params.id));
    },
  );

  api.post(
    '/api/batches/:id/close',
    {
      config: { permission: 'batches.close' },
      schema: {
        tags,
        description:
          "Closes a batch (M2a spec 3.5): the required parts are boxed from the oldest lots; each part's extras go `stock` (the default, from the newest lots) or `box`. A batch that is still open closes with what it has. With stock off `extras` is ignored and the extras are not counted.",
        params: IdParams,
        body: Type.Object({
          extras: Type.Optional(
            Type.Record(
              Type.String({ format: 'uuid' }),
              Type.Union([Type.Literal('box'), Type.Literal('stock')]),
            ),
          ),
        }),
        response: { 200: OrderSchema, 404: ErrorBody, 409: ErrorBody },
      },
      preValidation: async (request) => {
        request.body ??= {};
      },
    },
    async (request, reply) =>
      guarded(reply, 'batch_not_found', async () => {
        const touched = await deps.orders.closeBatch(
          request.params.id,
          request.body.extras ?? {},
          actorOf(request),
        );
        const orderId = touched.orderIds[0];
        if (orderId === undefined)
          return reply.code(404).send(fail('batch_not_found', 'No such batch'));
        return finish(reply, orderId, touched);
      }),
  );
}
