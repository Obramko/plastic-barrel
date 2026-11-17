import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  allocateRun,
  BookRuleError,
  type FarmHooks,
  type LotCount,
  type LotFilament,
  ordersByClaim,
  type RunningWork,
} from '@plastic-barrel/core';
import type {
  OrderBookStore,
  PlateRepository,
  PrintRunRepository,
  StockRepository,
  Touched,
} from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { announceTouched } from '../order-events.ts';
import { ErrorBody, IdParams } from '../schemas.ts';
import { sendBookRuleError } from './book-rules.ts';

const LotFilamentSchema = Type.Union([
  Type.Object({
    kind: Type.Literal('filaments'),
    filamentIds: Type.Array(Type.String(), { minItems: 1, maxItems: 20 }),
  }),
  Type.Object({ kind: Type.Literal('named'), namedColourId: Type.String({ format: 'uuid' }) }),
  Type.Object({ kind: Type.Literal('unknown') }),
]);
const Filaments = Type.Record(Type.String({ format: 'uuid' }), LotFilamentSchema, {
  description: 'The filament of each colour of the part, by role id; a colour left out is unknown.',
});
const Note = Type.Optional(
  Type.String({ maxLength: 500, description: 'Optional; it lands in the history.' }),
);
const Count = Type.Integer({ minimum: 0, maximum: 1_000_000 });
const LotCounts = Type.Array(
  Type.Object({
    batchId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()], {
      description: 'Null for the free parts; else the batch whose parts are counted.',
    }),
    filaments: Filaments,
    count: Count,
  }),
  { minItems: 1, maxItems: 100 },
);

const LotSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  partId: Type.String({ format: 'uuid' }),
  batchId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
  count: Type.Integer(),
  filaments: Filaments,
});

const LineSchema = Type.Object({
  orderId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
  batchId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
  partId: Type.String({ format: 'uuid' }),
  count: Type.Integer({ minimum: 0 }),
});

export interface StockRouteDeps {
  stock: StockRepository;
  runs: PrintRunRepository;
  plates: PlateRepository;
  hooks: FarmHooks;
  running: RunningWork;
  bookStore: OrderBookStore;
  onHookError: (error: unknown, tap: string) => void;
}

/**
 * Stock lots, movements, corrections by hand, a run's good parts and the allocation proposal (M2a
 * spec 2.8, 3.4, 3.8, section 6). Reading needs a sign-in and works with stock off; corrections need
 * `stock.adjust` and are refused while stock is off; good parts need `printers.operate` (plan R15).
 */
export function stockRoutes(app: FastifyInstance, deps: StockRouteDeps): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['stock'];
  const read = { permission: 'stock.view' } as const;
  const adjust = { permission: 'stock.adjust' } as const;
  const operate = { permission: 'printers.operate' } as const;
  const Touched = Type.Object({
    orderIds: Type.Array(Type.String({ format: 'uuid' })),
    partIds: Type.Array(Type.String({ format: 'uuid' })),
  });

  async function written(
    reply: FastifyReply,
    status: 200 | 201,
    work: () => Promise<Touched>,
    notFound: 'lot_not_found' | 'part_not_found' = 'lot_not_found',
  ) {
    try {
      const touched = await work();
      await announceTouched(deps.hooks, touched, deps.onHookError);
      return reply.code(status).send(touched);
    } catch (error) {
      if (error instanceof BookRuleError) return sendBookRuleError(reply, error, notFound);
      throw error;
    }
  }

  const actorOf = (request: { principal: { userId: string } | null }) => ({
    userId: request.principal?.userId ?? null,
  });

  api.get(
    '/api/stock',
    {
      config: read,
      schema: {
        tags,
        description: 'Per part with stock: the parts free and the parts held by batches.',
        response: {
          200: Type.Array(
            Type.Object({ partId: Type.String(), free: Type.Integer(), reserved: Type.Integer() }),
          ),
        },
      },
    },
    async () => deps.stock.summary(),
  );

  api.get(
    '/api/stock/lots',
    {
      config: read,
      schema: {
        tags,
        description:
          'Lots with parts in them, one per part, filaments and holder: free lots first, then lots of batches in the order they opened. Narrowed to a part, a batch, or free or held lots.',
        querystring: Type.Object({
          partId: Type.Optional(Type.String({ format: 'uuid' })),
          batchId: Type.Optional(Type.String({ format: 'uuid' })),
          free: Type.Optional(Type.Boolean()),
        }),
        response: { 200: Type.Array(LotSchema) },
      },
    },
    async (request) => {
      const { partId, batchId, free } = request.query;
      return deps.stock.lots({
        ...(partId === undefined ? {} : { partId }),
        ...(batchId === undefined ? {} : { batchId }),
        ...(free === undefined ? {} : { free }),
      });
    },
  );

  api.get(
    '/api/stock/movements',
    {
      config: read,
      schema: {
        tags,
        description:
          'Movements, newest first, of a part, a lot, a batch or an order; `before` (an ISO time) pages.',
        querystring: Type.Object({
          partId: Type.Optional(Type.String({ format: 'uuid' })),
          lotId: Type.Optional(Type.String({ format: 'uuid' })),
          batchId: Type.Optional(Type.String({ format: 'uuid' })),
          orderId: Type.Optional(Type.String({ format: 'uuid' })),
          before: Type.Optional(Type.String({ format: 'date-time' })),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 500 })),
        }),
        response: {
          200: Type.Array(
            Type.Object({
              id: Type.String(),
              lotId: Type.String(),
              partId: Type.String(),
              delta: Type.Integer(),
              reason: Type.String(),
              batchId: Type.Union([Type.String(), Type.Null()]),
              orderId: Type.Union([Type.String(), Type.Null()]),
              runId: Type.Union([Type.String(), Type.Null()]),
              userId: Type.Union([Type.String(), Type.Null()]),
              note: Type.String(),
              counted: Type.Union([
                Type.Object(
                  {
                    from: Type.Integer(),
                    to: Type.Integer(),
                    scope: Type.Union([Type.Literal('part'), Type.Literal('lot')]),
                  },
                  {
                    description:
                      "For a count made by hand: how many there were before it and how many were counted. `part` counts the part's total, free and held together; `lot` counts this movement's lot: the free parts of a colour, or one batch's parts of a colour.",
                  },
                ),
                Type.Null(),
              ]),
              at: Type.String({ format: 'date-time' }),
            }),
          ),
        },
      },
    },
    async (request) => {
      const { before, limit, ...filters } = request.query;
      const rows = await deps.stock.movements({
        ...Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== undefined)),
        ...(before === undefined ? {} : { before: new Date(before) }),
        limit: limit ?? 100,
      });
      return rows.map((row) => ({ ...row, at: row.at.toISOString() }));
    },
  );

  api.post(
    '/api/stock/lots',
    {
      config: adjust,
      schema: {
        tags,
        description:
          'Adds parts by hand to the free lot of their filaments, made when missing; 409 `stock_off` while stock is off.',
        body: Type.Object({
          partId: Type.String({ format: 'uuid' }),
          count: Type.Integer({ minimum: 1, maximum: 1_000_000 }),
          filaments: Filaments,
          note: Note,
        }),
        response: { 201: Touched, 400: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) =>
      written(reply, 201, () =>
        deps.stock.addLot(
          request.body as {
            partId: string;
            count: number;
            filaments: Record<string, LotFilament>;
            note?: string;
          },
          actorOf(request),
        ),
      ),
  );

  api.post(
    '/api/stock/lots/:id/correct',
    {
      config: adjust,
      schema: {
        tags,
        description:
          'Corrects one lot by `delta` parts; it cannot go below 0 (409 `below_zero`). To set a whole part to a count, use `PUT /api/stock/parts/{id}/count`.',
        params: IdParams,
        body: Type.Object({
          delta: Type.Integer({ minimum: -1_000_000, maximum: 1_000_000 }),
          note: Note,
        }),
        response: { 200: Touched, 400: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) =>
      written(reply, 200, () =>
        deps.stock.correctLot(
          request.params.id,
          request.body.delta,
          request.body.note ?? '',
          actorOf(request),
        ),
      ),
  );

  api.put(
    '/api/stock/parts/:id/count',
    {
      config: adjust,
      schema: {
        tags,
        description:
          "Sets a part to the number of parts a person counted. Give exactly one of three. `lots` sets lots one by one: the free parts of a colour (`batchId` null) or one batch's parts of a colour, each to its count, moving nothing else; a free lot is made when missing. `count` sets the whole part, free and held together, and `colours` some of its colours that way: more parts go to free stock, for `count` in the colour `filaments` names, by default the one colour the part has on hand, else an unknown colour; fewer come out of free stock first, then out of lots of batches, the newest batch first. Lots and colours left out stay as they are. The history records the count before and after. 400 `invalid_request` without exactly one of `count`, `colours` and `lots`, 400 `duplicate_colour` for a colour or lot named twice, 404 `part_not_found`, 404 `batch_not_found`, 409 `batch_closed`, 409 `stock_off` while stock is off.",
        params: IdParams,
        body: Type.Object({
          count: Type.Optional(Count),
          filaments: Type.Optional(Filaments),
          colours: Type.Optional(
            Type.Array(Type.Object({ filaments: Filaments, count: Count }), {
              minItems: 1,
              maxItems: 100,
            }),
          ),
          lots: Type.Optional(LotCounts),
          note: Note,
        }),
        response: { 200: Touched, 400: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const { count, filaments, colours, lots, note } = request.body as {
        count?: number;
        filaments?: Record<string, LotFilament>;
        colours?: Array<{ filaments: Record<string, LotFilament>; count: number }>;
        lots?: Array<{
          batchId: string | null;
          filaments: Record<string, LotFilament>;
          count: number;
        }>;
        note?: string;
      };
      const given = [count, colours, lots].filter((entry) => entry !== undefined).length;
      if (given !== 1 || (count === undefined && filaments !== undefined)) {
        return reply
          .code(400)
          .send(
            fail(
              'invalid_request',
              'Give one of `count` (with `filaments` if needed), `colours` and `lots`',
            ),
          );
      }
      const counted =
        lots !== undefined
          ? { lots }
          : colours !== undefined
            ? { colours }
            : { count: count ?? 0, ...(filaments === undefined ? {} : { filaments }) };
      return written(
        reply,
        200,
        () =>
          deps.stock.setCount(
            request.params.id,
            { ...counted, ...(note === undefined ? {} : { note }) },
            actorOf(request),
          ),
        'part_not_found',
      );
    },
  );

  api.post(
    '/api/stock/parts/:id/count/preview',
    {
      config: adjust,
      schema: {
        tags,
        description:
          "What setting lots of a part to counts (`lots`, as in `PUT /api/stock/parts/{id}/count`) would do with its free parts, without writing anything: `takes` lists the free parts open batches would take right after (spec 3.3), per batch and colour, so a person can put them in the batch's box first. `batchId` is null for a batch the count would open. Refuses as the count does.",
        params: IdParams,
        body: Type.Object({ lots: LotCounts }),
        response: {
          200: Type.Object({
            takes: Type.Array(
              Type.Object({
                batchId: Type.Union([Type.String(), Type.Null()]),
                orderId: Type.String(),
                batchNumber: Type.Integer(),
                filaments: Filaments,
                count: Type.Integer(),
              }),
            ),
          }),
          400: ErrorBody,
          404: ErrorBody,
          409: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const { lots } = request.body as { lots: LotCount[] };
      try {
        const takes = await deps.stock.previewLotCounts(request.params.id, lots);
        return reply.code(200).send({ takes });
      } catch (error) {
        if (error instanceof BookRuleError) {
          return sendBookRuleError(reply, error, 'part_not_found');
        }
        throw error;
      }
    },
  );

  api.post(
    '/api/stock/kits',
    {
      config: adjust,
      schema: {
        tags,
        description:
          'Adds kits of a product to free stock: one lot per BOM line of kits × quantity, every colour unknown unless `namedColourId` gives one for all.',
        body: Type.Object({
          productId: Type.String({ format: 'uuid' }),
          kits: Type.Integer({ minimum: 1, maximum: 100_000 }),
          namedColourId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
          note: Note,
        }),
        response: { 201: Touched, 400: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) =>
      written(reply, 201, () =>
        deps.stock.addKits(
          request.body.productId,
          request.body.kits,
          request.body.namedColourId,
          request.body.note ?? '',
          actorOf(request),
        ),
      ),
  );

  api.post(
    '/api/stock/good-parts',
    {
      config: operate,
      schema: {
        tags,
        description:
          "Records a print run's good parts against its allocation, line by line in its order (M2a spec 3.4, plan R29); parts allocated to no batch land in free stock. Works with stock off.",
        body: Type.Object({
          runId: Type.String({ format: 'uuid' }),
          lines: Type.Array(LineSchema, { maxItems: 500 }),
          filaments: Type.Record(Type.String({ format: 'uuid' }), Filaments),
        }),
        response: { 201: Touched, 400: ErrorBody },
      },
    },
    async (request, reply) =>
      written(reply, 201, () =>
        deps.stock.recordGoodParts(
          request.body as {
            runId: string;
            lines: Array<{
              orderId: string | null;
              batchId: string | null;
              partId: string;
              count: number;
            }>;
            filaments: Record<string, Record<string, LotFilament>>;
          },
          actorOf(request),
        ),
      ),
  );

  api.post(
    '/api/stock/good-parts/take-back',
    {
      config: operate,
      schema: {
        tags,
        description:
          'Takes parts of a run back, as for a reject (plan R15): newest first, never boxed parts. 409 `run_has_outcome` for a settled run: change its rejects instead (`PUT /api/print-runs/{id}/rejects`), which keeps the run and the stock in step.',
        body: Type.Object({
          runId: Type.String({ format: 'uuid' }),
          partId: Type.String({ format: 'uuid' }),
          count: Type.Integer({ minimum: 1, maximum: 100_000 }),
        }),
        response: { 200: Touched, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const run = await deps.runs.get(request.body.runId);
      if (run?.settledAt != null) {
        return reply
          .code(409)
          .send(
            fail(
              'run_has_outcome',
              'The run is settled: change its rejects instead of taking its parts back',
            ),
          );
      }
      return written(reply, 200, () => deps.stock.takeBack(request.body, actorOf(request)));
    },
  );

  api.post(
    '/api/allocations/proposal',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags,
        description:
          "Proposes how a plate version's parts go to open batches for the filament in each slot (M2a spec 3.8): the orders named in `orderIds` first, then every active order in the order of spec 3.3. A slot whose filament is null prints an unknown filament. Parts no batch takes come back as a line without a batch.",
        body: Type.Object({
          versionId: Type.String({ format: 'uuid' }),
          filamentIds: Type.Record(
            Type.String({ pattern: '^[0-9]+$' }),
            Type.Union([Type.String(), Type.Null()]),
          ),
          orderIds: Type.Optional(Type.Array(Type.String({ format: 'uuid' }), { maxItems: 100 })),
        }),
        response: { 200: Type.Array(LineSchema), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const version = await deps.plates.version(request.body.versionId);
      if (version === null)
        return reply.code(404).send(fail('version_not_found', 'No such plate version'));
      const filaments: Record<string, Record<string, LotFilament>> = {};
      for (const entry of version.roles) {
        const id = request.body.filamentIds[String(entry.slot)] ?? null;
        filaments[entry.partId] = {
          ...(filaments[entry.partId] ?? {}),
          [entry.roleId]:
            id === null ? { kind: 'unknown' } : { kind: 'filaments', filamentIds: [id] },
        };
      }
      const book = await deps.bookStore.read();
      const named = request.body.orderIds ?? [];
      const preference = [
        ...named.map((orderId) => ({ orderId, parts: null })),
        ...ordersByClaim(book)
          .filter((order) => !named.includes(order.id))
          .map((order) => ({ orderId: order.id, parts: null })),
      ];
      const open = book.batches.filter((b) => b.state === 'open').map((b) => b.id);
      const running = await deps.running.forBatches(open);
      return allocateRun(book, running, { yields: version.yields, filaments }, preference);
    },
  );
}
