import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { callSafely, type FarmHooks, type OrderPart, QueueRuleError } from '@plastic-barrel/core';
import {
  type OrderPartInput,
  type OrderRepository,
  type OrderRowPlace,
  OrderRuleError,
  type OrderWithNeeds,
  type QueueRepository,
  type SettingsRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import Type from 'typebox';
import { type ErrorCode, fail } from '../errors.ts';
import { datedForecast } from '../order-forecast.ts';
import type { QueueOutlook } from '../queue-outlook.ts';
import { DisplayName, ErrorBody, IdParams, RuleEffects, RuleEffectsIn } from '../schemas.ts';
import { ForecastSchema, PreviewRows } from './queue-forecast.ts';
import { GroupChoiceSchema, may, QueueRowSchema } from './queues.ts';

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
  effects: RuleEffectsIn,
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

/** The dates of an order before its last one, as they are sent and answered. */
const Earlier = Type.Array(
  Type.Object({
    deadline: Type.String({ format: 'date-time' }),
    quantity: Type.Integer({
      minimum: 1,
      maximum: 1_000_000,
      description: 'The kits, or the parts of an order for one part, due by this date.',
    }),
  }),
  {
    maxItems: 50,
    description:
      'The dates by which a share of the order is due before `deadline`, in time order; `deadline` is the date of what they leave of the quantity.',
  },
);

const OrderSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.String(),
  deadline: Type.Union([Type.String({ format: 'date-time' }), Type.Null()], {
    description: 'When all of the order is due; null for no deadline.',
  }),
  earlier: Earlier,
  dates: Type.Array(
    Type.Object({
      deadline: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
      quantity: Type.Integer(),
      made: Type.Integer({
        description:
          'The whole kits or parts made for this date, once the dates before it have theirs with the spares.',
      }),
      covered: Type.Boolean({
        description: 'Everything for this date and the ones before it is made, with the spares.',
      }),
      left: Type.Record(Type.String(), Type.Integer(), {
        description:
          'By part id, what is still to start for this date and the ones before it, spares included: what is made and what prints is taken off.',
      }),
    }),
    {
      description:
        'Every date of the order in time order, the last one included; what is made fills them in that order. The first one not covered is the nearest.',
    },
  ),
  customerId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
  target: Target,
  state: Type.Union([
    Type.Literal('active'),
    Type.Literal('paused'),
    Type.Literal('done'),
    Type.Literal('cancelled'),
  ]),
  pausedAt: Type.Optional(
    Type.Union([Type.String({ format: 'date-time' }), Type.Null()], {
      description:
        'When the pause the order is in began, which tells one pause from the next; null when it is not paused.',
    }),
  ),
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
          effects: RuleEffects,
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
      made: Type.Integer({
        description:
          'Good parts made so far: the count frozen at the move plus what the runs printed for the order made.',
      }),
      printing: Type.Integer({ description: 'Parts the order’s runs print now.' }),
      left: Type.Integer({
        description:
          'max(0, required + margin − made − printing): the counter every row from the order reads (shared order counter spec 5.2).',
      }),
      queues: Type.Array(
        Type.Object({
          queueId: Type.String({ format: 'uuid' }),
          rowId: Type.String({ format: 'uuid' }),
          owner: Type.Object({
            kind: Type.Union([Type.Literal('location'), Type.Literal('printer')]),
            id: Type.String({ format: 'uuid' }),
          }),
          preset: Type.Union([
            Type.Literal('manual'),
            Type.Literal('day'),
            Type.Literal('night'),
            Type.Literal('rest'),
            Type.Null(),
          ]),
          name: Type.Union([Type.String(), Type.Null()]),
          cap: Type.Union([Type.Integer(), Type.Null()], {
            description:
              'The row’s cap of the part, "not more than N from this queue"; null for none.',
          }),
        }),
        { description: 'The queues where rows of the order make this part.' },
      ),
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
  effects?: string[] | null;
};

/** The rules as the order book takes them, or the refusal of a rule without materials (R31). */
function partsIn(
  parts: Array<{ partId: string; margin: OrderPart['margin']; rules: RuleBody[] }>,
): OrderPartInput[] | null {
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
      ...(rule.effects === undefined ? {} : { effects: rule.effects }),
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
  queues: QueueRepository;
  outlook: Pick<QueueOutlook, 'preview' | 'rowForecast' | 'span'>;
  settingsRepository: SettingsRepository;
  hooks: FarmHooks;
  onHookError: (error: unknown, tap: string) => void;
}

const earlierIn = (earlier: ReadonlyArray<{ deadline: string; quantity: number }>) =>
  earlier.map(({ deadline, quantity }) => ({ deadline: new Date(deadline), quantity }));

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
    case 'unknown_effect':
    case 'unknown_colour':
    case 'dates_over_total':
    case 'dates_repeat':
    case 'dates_after_deadline':
      return answer(400, error.code);
  }
}

/** An order as the API answers it, with where its rows stand. */
function orderOut(order: OrderWithNeeds, places: OrderRowPlace[] = []) {
  return {
    id: order.id,
    name: order.name,
    deadline: order.deadline?.toISOString() ?? null,
    earlier: (order.earlier ?? []).map(({ deadline, quantity }) => ({
      deadline: deadline.toISOString(),
      quantity,
    })),
    dates: order.dates.map(({ deadline, quantity, made, covered, parts }) => ({
      deadline: deadline?.toISOString() ?? null,
      quantity,
      made,
      covered,
      left: Object.fromEntries(Object.entries(parts).map(([id, part]) => [id, part.left])),
    })),
    customerId: order.customerId,
    target: order.target,
    state: order.state,
    pausedAt: order.pausedAt?.toISOString() ?? null,
    parts: order.parts,
    createdAt: order.createdAt.toISOString(),
    needs: order.needs.map((need) => ({
      ...need,
      queues: places
        .filter((place) => place.partIds.includes(need.partId))
        .map(({ queueId, rowId, owner, preset, name, caps }) => ({
          queueId,
          rowId,
          owner,
          preset,
          name,
          cap: caps[need.partId] ?? null,
        })),
    })),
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

  async function out(order: OrderWithNeeds) {
    return orderOut(order, (await deps.queues.orderRows([order.id])).get(order.id) ?? []);
  }

  async function changed(order: OrderWithNeeds) {
    await callSafely(deps.hooks.orderChanged, { orderId: order.id }, deps.onHookError);
    return out(order);
  }

  /** Tells the queues of the order's rows, so their pages show it paused, resumed or gone. */
  async function announceRows(queueIds: string[]) {
    for (const queueId of new Set(queueIds)) {
      await callSafely(deps.hooks.queueChanged, { queueId }, deps.onHookError);
    }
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
      const places = await deps.queues.orderRows(orders.map((order) => order.id));
      return orders.map((order) => orderOut(order, places.get(order.id) ?? []));
    },
  );

  api.post(
    '/api/orders',
    {
      config: manage,
      schema: {
        tags,
        description:
          "Creates an active order. It takes its product's customer unless `customerId` is sent; an archived product or part answers 400 `archived_target`. Each colour rule needs its materials (400 `materials_required`). `earlier` splits it by dates: they leave something of the quantity for the last date (400 `dates_over_total`), differ (400 `dates_repeat`) and come before `deadline` when there is one (400 `dates_after_deadline`).",
        body: Type.Object({
          name: DisplayName,
          deadline: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
          earlier: Type.Optional(Earlier),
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
            ...(body.earlier === undefined ? {} : { earlier: earlierIn(body.earlier) }),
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

  const noEnd = Type.Union(
    [Type.Literal('horizon'), Type.Literal('caps'), Type.Literal('unknown'), Type.Null()],
    {
      description:
        'Why `at` is null: `horizon`, it is not done within the 28 days of the forecast; `caps`, the rows of the order are capped below what it needs; `unknown`, a part of it has no known end, such as one whose print is paused or that is in no queue. Null when `at` is given.',
    },
  );
  api.get(
    '/api/orders/forecast',
    {
      config: { permission: 'orders.view' },
      schema: {
        tags,
        description:
          'When the player played forward ends each active order with a deadline, and whether that is after the deadline (scheduler rethink spec 9.5). `dates` says the same of each date of the order that is not covered; the order is late when any of them is. An end counts the prints that run now. What is known gives the earliest possible end, and a date is late when that alone misses its deadline: `at` is then null when the end itself is not known, and `noEnd` says why. An order is left out when there is nothing to say: a part of it has no known end and the rest is in time. While auto starts are off no end is known, so only a deadline that passed makes an order late. Each location is played on its own; an order with rows in two ends at the earliest location that makes a part alone, which is never earlier than the real end (shared order counter spec 9.3).',
        response: {
          200: Type.Array(
            Type.Object({
              orderId: Type.String({ format: 'uuid' }),
              at: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
              noEnd,
              late: Type.Boolean(),
              dates: Type.Array(
                Type.Object({
                  deadline: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
                  at: Type.Union([Type.String({ format: 'date-time' }), Type.Null()], {
                    description:
                      'When everything for the date and the ones before it is made; null when the forecast gives no end.',
                  }),
                  noEnd,
                  late: Type.Boolean(),
                }),
                {
                  description:
                    'The dates not covered yet of which the forecast can say something, in time order.',
                },
              ),
            }),
          ),
        },
      },
    },
    async () => {
      const orders = (await deps.orders.list({ state: 'active' })).filter((order) =>
        order.dates.some((date) => date.deadline !== null),
      );
      const ids = orders.map((order) => order.id);
      const [places, prints] = await Promise.all([
        deps.queues.orderRows(ids),
        deps.orders.prints(ids),
      ]);
      const span = deps.outlook.span();
      /** The location each queue owner plays in, for an order with rows in two (spec 9.3). */
      const locations = new Map<string, string>();
      for (const { owner } of [...places.values()].flat()) {
        if (locations.has(owner.id)) continue;
        locations.set(
          owner.id,
          owner.kind === 'location' ? owner.id : await deps.queues.locationOf(owner.id),
        );
      }
      const located = new Map(
        [...places].map(([orderId, rows]) => [
          orderId,
          rows.map((place) => ({
            ...place,
            locationId: locations.get(place.owner.id) ?? place.owner.id,
          })),
        ]),
      );
      const { ends, makes, planned, ready } = await deps.outlook.rowForecast(
        [...located.values()].flat(),
      );
      return orders.flatMap((order) => {
        const rows = located.get(order.id) ?? [];
        const rowIds = new Set(rows.map((row) => row.rowId));
        /** When the last running print of each part is ready; null once one has no known end. */
        const printing = new Map<string, Date | null>();
        for (const print of prints.filter((one) => one.orderId === order.id)) {
          const at = print.printerId === null ? null : (ready.get(print.printerId) ?? null);
          for (const partId of print.partIds) {
            const known = printing.get(partId);
            const later = known === undefined || (known !== null && at !== null && at > known);
            if (at === null || later) printing.set(partId, at);
          }
        }
        const forecast = datedForecast(
          order,
          rows,
          { ends, makes, planned: planned.filter((one) => rowIds.has(one.rowId)), printing },
          span,
        );
        if (forecast === null) return [];
        const iso = (at: Date | null) => at?.toISOString() ?? null;
        return [
          {
            ...forecast,
            at: iso(forecast.at),
            dates: forecast.dates.map((date) => ({
              ...date,
              deadline: iso(date.deadline),
              at: iso(date.at),
            })),
          },
        ];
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
      return out(order);
    },
  );

  api.patch(
    '/api/orders/:id',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Changes an order; fields left out stay. `earlier` replaces the dates before the last one; it, `quantity` and `deadline` are judged by what the change makes of them (400 `dates_over_total`, `dates_repeat`, `dates_after_deadline`). `parts` replaces the margins and colour rules; the new rules of a part reach the order’s rows in queues that still hold its old rules, and a row whose rules were changed by hand keeps them. `made` corrects the good parts made of the parts it names (scheduler rethink spec 16.2); 0 clears one, and a part the order does not make answers 400 `invalid_rule`. An active order whose parts are all made becomes done, and a done one that needs more again becomes active.',
        params: IdParams,
        body: Type.Object({
          name: Type.Optional(DisplayName),
          deadline: Type.Optional(Type.Union([Type.String({ format: 'date-time' }), Type.Null()])),
          earlier: Type.Optional(Earlier),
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
      const { parts: rawParts, deadline, earlier, ...rest } = request.body;
      const parts = rawParts === undefined ? undefined : partsIn(rawParts);
      if (parts === null) return reply.code(400).send(MATERIALS_REQUIRED);
      return guarded(reply, async () => {
        const order = await deps.orders.update(request.params.id, {
          ...rest,
          ...(deadline === undefined
            ? {}
            : { deadline: deadline === null ? null : new Date(deadline) }),
          ...(earlier === undefined ? {} : { earlier: earlierIn(earlier) }),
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
          // A cancelled order's rows go; its running prints finish and still count (spec 9.4).
          const queueIds =
            action === 'cancel'
              ? await deps.queues.removeOrderRows(order.id)
              : ((await deps.queues.orderRows([order.id])).get(order.id) ?? []).map(
                  (place) => place.queueId,
                );
          await announceRows(queueIds);
          return changed(order);
        }),
    );
  }

  api.post(
    '/api/orders/:id/queue/preview',
    {
      config: { permission: ['queues.rows', 'prints.start'] },
      schema: {
        tags,
        description:
          'The rough forecast of putting the order into a queue (scheduler rethink spec 9.3): the plates and printer hours the rows take, and when they would start and end behind what the queue holds. Changes nothing.',
        params: IdParams,
        body: Type.Object({ queueId: Type.String({ format: 'uuid' }), rows: PreviewRows }),
        response: {
          200: ForecastSchema,
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      try {
        const forecast = await deps.outlook.preview(request.body.queueId, request.body.rows);
        return {
          ...forecast,
          startsAt: forecast.startsAt?.toISOString() ?? null,
          endsAt: forecast.endsAt?.toISOString() ?? null,
        };
      } catch (error) {
        if (error instanceof QueueRuleError) {
          return reply.code(404).send(fail('queue_not_found', 'No such queue'));
        }
        throw error;
      }
    },
  );

  api.post(
    '/api/orders/:id/queue',
    {
      config: { permission: ['queues.rows', 'prints.start'] },
      schema: {
        tags,
        description:
          'Puts an order into a queue (scheduler rethink spec 9.3): one row from the order per set of parts, its plates as variants, all rows in one group. Each row draws on the order’s counter; its targets are caps, null for none. A row whose parts all have a row of this order in the queue already is left out (shared order counter spec 6.2b), so the answer may be shorter than the request. Each row copies the order’s colour rules of its parts; a later change of the order’s rules reaches every row that still holds the copy, and a row whose rules were changed by hand keeps them. 409 `order_not_active` for a done or cancelled order; 400 `no_variant`, `no_target` or `mixed_parts` for a row the plates and targets do not make.',
        params: IdParams,
        body: Type.Object({
          queueId: Type.String({ format: 'uuid' }),
          group: GroupChoiceSchema,
          rows: Type.Array(
            Type.Object({
              plateIds: Type.Array(Type.String({ format: 'uuid' }), { minItems: 1, maxItems: 20 }),
              targets: Type.Record(
                Type.String({ format: 'uuid' }),
                Type.Union([Type.Integer({ minimum: 1, maximum: 1_000_000 }), Type.Null()], {
                  description:
                    'The cap, "not more than N from this queue"; null for none (shared order counter spec 6.2a).',
                }),
                { maxProperties: 50 },
              ),
            }),
            { minItems: 1, maxItems: 20 },
          ),
        }),
        response: {
          201: Type.Array(QueueRowSchema),
          400: ErrorBody,
          403: ErrorBody,
          404: ErrorBody,
          409: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const order = await deps.orders.get(request.params.id);
      if (order === null) return reply.code(404).send(fail('order_not_found', 'No such order'));
      if (order.state !== 'active' && order.state !== 'paused') {
        return reply.code(409).send(fail('order_not_active', `The order is ${order.state}`));
      }
      let queue: Awaited<ReturnType<QueueRepository['get']>>;
      try {
        queue = await deps.queues.get(request.body.queueId);
      } catch (error) {
        if (error instanceof QueueRuleError) {
          return reply.code(404).send(fail('queue_not_found', 'No such queue'));
        }
        throw error;
      }
      if (!may(request, queue.owner, 'rows')) {
        return reply
          .code(403)
          .send(fail('missing_permission', 'Missing permission for this queue'));
      }
      const rules = (partId: string) =>
        order.parts.find((part) => part.partId === partId)?.rules ?? [];
      const queued = new Set(
        queue.rows
          .filter((row) => row.orderId === order.id)
          .flatMap((row) => Object.keys(row.targets)),
      );
      const fresh = request.body.rows.filter((row) =>
        Object.keys(row.targets).some((partId) => !queued.has(partId)),
      );
      if (fresh.length === 0) return reply.code(201).send([]);
      try {
        const rows = await deps.queues.addRows(
          queue.id,
          fresh.map((row) => ({
            orderId: order.id,
            plateIds: row.plateIds,
            targets: row.targets,
            rules: Object.fromEntries(Object.keys(row.targets).map((id) => [id, rules(id)])),
          })),
          request.body.group,
        );
        await announceRows([queue.id]);
        await callSafely(deps.hooks.orderChanged, { orderId: order.id }, deps.onHookError);
        return reply.code(201).send(rows);
      } catch (error) {
        if (error instanceof QueueRuleError) {
          const status = error.code === 'not_found' ? 404 : 400;
          return reply
            .code(status)
            .send(fail(error.code === 'not_found' ? 'queue_not_found' : error.code, error.message));
        }
        throw error;
      }
    },
  );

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
