import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { callSafely, type FarmHooks, type OrderPart } from '@plastic-barrel/core';
import {
  type OrderRepository,
  OrderRuleError,
  type OrderWithNeeds,
  type SettingsRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import Type from 'typebox';
import { type ErrorCode, fail } from '../errors.ts';
import { DisplayName, ErrorBody, IdParams } from '../schemas.ts';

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
  deadline: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
  customerId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
  target: Target,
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
  needs: Type.Array(
    Type.Object({
      partId: Type.String({ format: 'uuid' }),
      required: Type.Integer({ description: 'The kits times the BOM quantity, or the count.' }),
      margin: Type.Integer({ description: 'The spare parts on top, over the whole order.' }),
      made: Type.Integer({ description: 'Good parts made so far.' }),
      left: Type.Integer({ description: 'max(0, required + margin − made).' }),
    }),
    { description: 'What the order needs of each part and how much of it is made, in BOM order.' },
  ),
  demand: Type.Record(Type.String(), Type.Integer(), {
    description: 'Parts still to make per part: `left` of each part; empty unless active.',
  }),
});

const OrderSettings = Type.Object({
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

/** The order's own values of the settings an order holds (M2a spec 2.6). */
function orderSettingsOf(values: object) {
  const own = values as Partial<Record<'colourMatchDeltaE', number>>;
  return {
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
  onHookError: (error: unknown, tap: string) => void;
}

/** The status and code of an order change the rules refused. */
function sendRuleError(reply: FastifyReply, error: OrderRuleError): FastifyReply {
  const answer = (status: number, code: ErrorCode) =>
    reply.code(status).send(fail(code, error.message));
  switch (error.code) {
    case 'not_found':
      return answer(404, 'order_not_found');
    case 'not_active':
      return answer(409, 'order_not_active');
    case 'archived':
      return answer(400, 'archived_target');
    case 'invalid_rule':
      return answer(400, 'invalid_rule');
  }
}

/** An order as the API answers it. */
function orderOut(order: OrderWithNeeds) {
  return {
    id: order.id,
    name: order.name,
    deadline: order.deadline?.toISOString() ?? null,
    customerId: order.customerId,
    target: order.target,
    state: order.state,
    parts: order.parts,
    createdAt: order.createdAt.toISOString(),
    needs: order.needs,
    demand:
      order.state === 'active'
        ? Object.fromEntries(
            order.needs.filter((need) => need.left > 0).map((need) => [need.partId, need.left]),
          )
        : {},
  };
}

/**
 * Orders (M2a spec 2.6, scheduler rethink spec 9). Everyone with `orders.view` reads them;
 * `orders.manage` creates, changes, pauses, resumes and cancels them, corrects the parts they made
 * and sets their own settings.
 */
export function orderRoutes(app: FastifyInstance, deps: OrderRouteDeps): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['orders'];
  const manage = { permission: 'orders.manage' } as const;

  async function changed(order: OrderWithNeeds) {
    await callSafely(deps.hooks.orderChanged, { orderId: order.id }, deps.onHookError);
    return orderOut(order);
  }

  async function guarded<T>(reply: FastifyReply, work: () => Promise<T>) {
    try {
      return await work();
    } catch (error) {
      if (error instanceof OrderRuleError) return sendRuleError(reply, error);
      throw error;
    }
  }

  api.get(
    '/api/orders',
    {
      config: { permission: 'orders.view' },
      schema: {
        tags,
        description:
          'Orders, oldest first, with what they need and have made; `state` keeps one state.',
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
      return orders.map(orderOut);
    },
  );

  api.post(
    '/api/orders',
    {
      config: manage,
      schema: {
        tags,
        description:
          "Creates an active order. It takes its product's customer unless `customerId` is sent; an archived product or part answers 400 `archived_target`. Each colour rule needs its materials (400 `materials_required`).",
        body: Type.Object({
          name: DisplayName,
          deadline: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
          customerId: Type.Optional(Type.Union([Type.String({ format: 'uuid' }), Type.Null()])),
          target: Target,
          parts: Type.Array(PartSchema, { maxItems: 200 }),
        }),
        response: { 201: OrderSchema, 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const parts = partsIn(request.body.parts);
      if (parts === null) return reply.code(400).send(MATERIALS_REQUIRED);
      const body = request.body;
      return guarded(reply, async () => {
        const order = await deps.orders.create(
          {
            name: body.name,
            deadline: body.deadline === null ? null : new Date(body.deadline),
            ...(body.customerId === undefined ? {} : { customerId: body.customerId }),
            target: body.target,
            parts,
          },
          request.principal?.userId ?? null,
        );
        return reply.code(201).send(await changed(order));
      });
    },
  );

  api.get(
    '/api/orders/:id',
    {
      config: { permission: 'orders.view' },
      schema: {
        tags,
        description: 'An order with what it needs of each part and how much of it is made.',
        params: IdParams,
        response: { 200: OrderSchema, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const order = await deps.orders.get(request.params.id);
      if (order === null) return reply.code(404).send(fail('order_not_found', 'No such order'));
      return orderOut(order);
    },
  );

  api.patch(
    '/api/orders/:id',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Changes an order; fields left out stay. `parts` replaces the margins and colour rules. `made` corrects the good parts made of the parts it names (scheduler rethink spec 16.2); 0 clears one, and a part the order does not make answers 400 `invalid_rule`. An active order whose parts are all made becomes done, and a done one that needs more again becomes active.',
        params: IdParams,
        body: Type.Object({
          name: Type.Optional(DisplayName),
          deadline: Type.Optional(Type.Union([Type.String({ format: 'date-time' }), Type.Null()])),
          customerId: Type.Optional(Type.Union([Type.String({ format: 'uuid' }), Type.Null()])),
          quantity: Type.Optional(Type.Integer({ minimum: 1, maximum: 1_000_000 })),
          parts: Type.Optional(Type.Array(PartSchema, { maxItems: 200 })),
          made: Type.Optional(
            Type.Record(
              Type.String({ format: 'uuid' }),
              Type.Integer({ minimum: 0, maximum: 10_000_000 }),
            ),
          ),
        }),
        response: { 200: OrderSchema, 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { parts: rawParts, deadline, ...rest } = request.body;
      const parts = rawParts === undefined ? undefined : partsIn(rawParts);
      if (parts === null) return reply.code(400).send(MATERIALS_REQUIRED);
      return guarded(reply, async () => {
        const order = await deps.orders.update(request.params.id, {
          ...rest,
          ...(deadline === undefined
            ? {}
            : { deadline: deadline === null ? null : new Date(deadline) }),
          ...(parts === undefined ? {} : { parts }),
        });
        return changed(order);
      });
    },
  );

  for (const [action, description] of [
    ['pause', 'Pauses an active order: it keeps what it made and asks for nothing.'],
    ['resume', 'Resumes a paused order.'],
    ['cancel', 'Cancels an active or paused order; running prints are not stopped.'],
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
        guarded(reply, async () => {
          const order =
            action === 'cancel'
              ? await deps.orders.cancel(request.params.id)
              : await deps.orders.setPaused(request.params.id, action === 'pause');
          return changed(order);
        }),
    );
  }

  api.get(
    '/api/orders/:id/settings',
    {
      config: { permission: 'orders.view' },
      schema: {
        tags,
        description:
          "The order's own value of `colourMatchDeltaE`; a missing one follows the farm.",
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
        description: "Sets the order's own values; null clears one so the farm's applies.",
        params: IdParams,
        body: OrderSettings,
        response: { 200: OrderSettings, 404: ErrorBody },
      },
    },
    async (request, reply) =>
      guarded(reply, async () => {
        await deps.orders.setSettings(request.params.id, request.body);
        await callSafely(deps.hooks.orderChanged, { orderId: request.params.id }, deps.onHookError);
        return orderSettingsOf(await deps.settingsRepository.overrides('order', request.params.id));
      }),
  );
}
