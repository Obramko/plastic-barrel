import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  buildCatalogInput,
  type FarmRuntime,
  type RunningWork,
  type RunVersion,
  runVersionsOf,
  type SchedulerOrder,
  type SchedulerPlate,
  type SpareSpool,
  type SpoolmanDirectory,
  spareSpoolsOf,
} from '@plastic-barrel/core';
import type { CatalogInputRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { HassleSchema } from './routes/plates.ts';

/** The catalog half of the scheduler's input (M2a spec section 7). */
export interface CatalogInput {
  plates: SchedulerPlate[];
  orders: SchedulerOrder[];
  spareSpools: SpareSpool[];
  /** Every plate version by id, for what running prints deliver and when they end. */
  versions: Map<string, RunVersion>;
}

/**
 * Builds the scheduler's catalog input from the database, the farm's Spoolman and the printers'
 * active spools; running work comes from the print runs (`RunningWork`). `SchedulerInputs` reads
 * it for the whole input (M3 plan, Task 7.1).
 */
export class CatalogInputSource {
  readonly #deps: {
    repository: CatalogInputRepository;
    spoolman: Pick<SpoolmanDirectory, 'filaments' | 'spools'>;
    farm: Pick<FarmRuntime, 'views'>;
    running: RunningWork;
  };

  constructor(deps: {
    repository: CatalogInputRepository;
    spoolman: Pick<SpoolmanDirectory, 'filaments' | 'spools'>;
    farm: Pick<FarmRuntime, 'views'>;
    running: RunningWork;
  }) {
    this.#deps = deps;
  }

  async build(): Promise<CatalogInput> {
    const filaments = await this.#deps.spoolman.filaments();
    const snapshot = await this.#deps.repository.snapshot(filaments);
    const open = snapshot.book.batches.filter((b) => b.state === 'open').map((b) => b.id);
    const running = await this.#deps.running.forBatches(open);
    const { plates, orders } = buildCatalogInput(snapshot, filaments, running);
    const active = new Set(
      this.#deps.farm
        .views()
        .flatMap((view) =>
          view.spool?.source === 'spoolman' && view.spool.id !== null ? [view.spool.id] : [],
        ),
    );
    const spareSpools = spareSpoolsOf(await this.#deps.spoolman.spools(), active, filaments);
    return { plates, orders, spareSpools, versions: runVersionsOf(snapshot) };
  }
}

const RoleRuleSchema = Type.Object({
  roleId: Type.String(),
  materials: Type.Union([Type.Array(Type.String()), Type.Null()]),
  accepts: Type.Union([Type.Array(Type.Array(Type.String())), Type.Null()]),
  mixing: Type.Boolean(),
});

/** `GET /api/scheduler/catalog` (plan R27): the plates and orders as the scheduler sees them. */
export function catalogInputRoutes(
  app: FastifyInstance,
  deps: { source: CatalogInputSource },
): void {
  app.withTypeProvider<TypeBoxTypeProvider>().get(
    '/api/scheduler/catalog',
    {
      config: { permission: 'printers.view' },
      schema: {
        tags: ['scheduler'],
        description:
          "The catalog half of the scheduler's input (M2a spec section 7): printable plates with their slots and role maps, the demand of active orders with each colour's rule resolved into Spoolman filament ids, and the spare spools on hand.",
        response: {
          200: Type.Object({
            plates: Type.Array(
              Type.Object({
                id: Type.String(),
                versionId: Type.String(),
                name: Type.String(),
                profileId: Type.String(),
                requiredTags: Type.Array(Type.String()),
                durationS: Type.Number({ description: "The slicer's print time, in seconds." }),
                historyS: Type.Union([Type.Number(), Type.Null()], {
                  description:
                    'The print time from the finished prints of the version, in seconds; null without one, and the scheduler plans with durationS.',
                }),
                filamentG: Type.Number(),
                bedTempC: Type.Number(),
                yields: Type.Record(Type.String(), Type.Integer()),
                slots: Type.Array(
                  Type.Object({
                    slot: Type.Integer(),
                    compatibleFilamentIds: Type.Union([Type.Array(Type.String()), Type.Null()]),
                    material: Type.String(),
                    filamentG: Type.Number(),
                  }),
                ),
                roles: Type.Array(
                  Type.Object({
                    partId: Type.String(),
                    roleId: Type.String(),
                    slot: Type.Integer(),
                  }),
                ),
                hassle: HassleSchema,
              }),
            ),
            orders: Type.Array(
              Type.Object({
                id: Type.String(),
                name: Type.String(),
                queueId: Type.String(),
                priority: Type.Integer(),
                deadline: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
                demand: Type.Array(
                  Type.Object({
                    partId: Type.String(),
                    count: Type.Integer(),
                    roles: Type.Array(RoleRuleSchema),
                  }),
                ),
              }),
            ),
            spareSpools: Type.Array(
              Type.Object({
                id: Type.String(),
                filamentId: Type.String(),
                material: Type.String(),
                remainingG: Type.Union([Type.Number(), Type.Null()]),
              }),
            ),
          }),
        },
      },
    },
    async () => {
      const { plates, orders, spareSpools } = await deps.source.build();
      return {
        plates,
        spareSpools,
        orders: orders.map((order) => ({
          ...order,
          deadline: order.deadline?.toISOString() ?? null,
        })),
      };
    },
  );
}
