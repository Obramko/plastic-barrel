import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { ErrorBody, fail } from '../errors.ts';
import { RunOutcomeError, type RunOutcomes } from '../run-outcomes.ts';
import { type PrintRunDeps, RunSchema, runOut } from './print-runs.ts';

interface RunOutcomeRouteDeps extends PrintRunDeps {
  outcomes: RunOutcomes;
}

const tags = ['print runs'];
const IdParams = Type.Object({ id: Type.String({ format: 'uuid' }) });

/** Changing what a settled run delivered, and finishing runs that wait for details (M2c spec 4). */
export function runOutcomeRoutes(app: FastifyInstance, deps: RunOutcomeRouteDeps): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const reject = { permission: 'prints.reject' } as const;
  const signedIn = { permission: 'authenticated' } as const;

  api.get(
    '/api/print-runs/details-count',
    {
      config: signedIn,
      schema: {
        tags,
        description: 'How many runs carry a `details` mark of either kind: the menu badge.',
        response: { 200: Type.Object({ count: Type.Integer() }) },
      },
    },
    async () => ({ count: await deps.runs.countWithDetails() }),
  );

  api.put(
    '/api/print-runs/:id/rejects',
    {
      config: reject,
      schema: {
        tags,
        description:
          'Gives a settled run its rejects: the full count of each part that failed, by part id (the objects the printer skipped included), and clears its `details` mark. A run that waited for details lands its good lines now; any other settled run lands the parts it rejects less and takes back the parts it rejects more from the lots it printed, never from boxed parts, and takes what it finds. 400 `reject_above_yield` for more rejects of a part than the run made; 400 `reject_below_skipped` for fewer rejects of a part than the objects the printer skipped (they always count as rejects); 409 `run_not_settled` while the run prints or its plate waits to be cleared; 409 `run_delivered_nothing` for a cancelled or failed run.',
        params: IdParams,
        body: Type.Object({
          rejects: Type.Record(Type.String(), Type.Integer({ minimum: 0 })),
        }),
        response: { 200: RunSchema, 400: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        const run = await deps.outcomes.changeRejects(
          request.params.id,
          request.body.rejects,
          request.principal?.userId ?? null,
        );
        const [labelled] = await deps.runs.labelled([run]);
        if (labelled === undefined) return reply.code(404).send(fail('not_found', 'No such run'));
        return await runOut(deps, labelled);
      } catch (error) {
        if (!(error instanceof RunOutcomeError)) throw error;
        return reply.code(error.status).send(fail(error.code, error.message));
      }
    },
  );

  api.post(
    '/api/print-runs/recount',
    {
      config: reject,
      schema: {
        tags,
        description:
          'Spreads the rejects of a counted pile over the ticked runs, each of which must wait for details (`needs_details` or `check_rejects`). A row is a part in one filament set (`filamentKey`, as the response lists it): give the rejected count or the good count; a row left out means no rejects of that part. Each run gets a share in proportion to what it yielded, rounded down with the rest going to the largest remainders, the oldest run first on a tie, and no run gets more than it yielded. The parts the printer skipped are rejected already and stay so: they are left out of the number printed, and each run keeps them on top of its share. The answer lists every part and filament the ticked runs printed with that number, and what each run gets by part id. With `preview: true` nothing is written. Otherwise every run is written as a change of its rejects is, in one transaction, and loses its mark. 400 `recount_row_invalid` for a row no ticked run yields, a count above what was printed or a row given twice (nothing is written); 409 `run_has_no_details` for a ticked run without a mark; 409 `run_not_settled` and `run_delivered_nothing` as for a change of rejects; 404 for an unknown run.',
        body: Type.Object({
          runIds: Type.Array(Type.String({ format: 'uuid' }), { minItems: 1 }),
          rows: Type.Array(
            Type.Object({
              partId: Type.String({ format: 'uuid' }),
              filamentKey: Type.String(),
              rejected: Type.Optional(Type.Integer({ minimum: 0 })),
              good: Type.Optional(Type.Integer({ minimum: 0 })),
            }),
          ),
          preview: Type.Boolean(),
        }),
        response: {
          200: Type.Object({
            rows: Type.Array(
              Type.Object({
                partId: Type.String(),
                filamentKey: Type.String(),
                printed: Type.Integer(),
              }),
            ),
            spread: Type.Record(Type.String(), Type.Record(Type.String(), Type.Integer())),
          }),
          400: ErrorBody,
          404: ErrorBody,
          409: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      try {
        return await deps.outcomes.recount(request.body, request.principal?.userId ?? null);
      } catch (error) {
        if (!(error instanceof RunOutcomeError)) throw error;
        return reply.code(error.status).send(fail(error.code, error.message));
      }
    },
  );

  api.post(
    '/api/print-runs/:id/all-good',
    {
      config: reject,
      schema: {
        tags,
        description:
          'Says the run’s rejects are right as they are. A `needs_details` run keeps the rejects it has (usually none) and lands its good lines; a `check_rejects` run only loses the mark, its parts having landed. 409 `no_details_mark` for a run with no mark.',
        params: IdParams,
        response: { 200: RunSchema, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        const run = await deps.outcomes.allGood(
          request.params.id,
          request.principal?.userId ?? null,
        );
        const [labelled] = await deps.runs.labelled([run]);
        if (labelled === undefined) return reply.code(404).send(fail('not_found', 'No such run'));
        return await runOut(deps, labelled);
      } catch (error) {
        // Only a change of rejects can be above the yield.
        if (!(error instanceof RunOutcomeError) || error.status === 400) throw error;
        return reply.code(error.status).send(fail(error.code, error.message));
      }
    },
  );
}
