import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { AccountRepository, ChannelRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { ErrorBody, fail } from '../errors.ts';
import { shownBy, showsPrinter } from '../kiosk-shows.ts';
import { RunOutcomeError, type RunOutcomes } from '../run-outcomes.ts';
import { ActorQuery, ChatParams, linkedChatUser } from './chat-person.ts';
import { type PrintRunDeps, RunSchema, runOut } from './print-runs.ts';

interface RunOutcomeRouteDeps extends PrintRunDeps {
  outcomes: RunOutcomes;
  channels: ChannelRepository;
  accounts: AccountRepository;
}

const tags = ['print runs'];
const IdParams = Type.Object({ id: Type.String({ format: 'uuid' }) });
const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) =>
  Type.Union([schema, Type.Null()]);

const NamedLineSchema = Type.Object({
  orderId: Nullable(Type.String()),
  orderName: Nullable(Type.String()),
  partId: Type.String(),
  partName: Type.String(),
  count: Type.Integer(),
});

const BindOptionsSchema = Type.Object({
  plates: Type.Array(
    Type.Object({
      id: Type.String({ format: 'uuid' }),
      name: Type.String(),
      similarity: Type.Number({
        description: 'How near the plate’s name is to the run’s file name, from 0 to 1.',
      }),
      latestVersionId: Type.String({ format: 'uuid' }),
      versions: Type.Array(
        Type.Object({
          id: Type.String({ format: 'uuid' }),
          number: Type.Integer(),
          durationS: Nullable(Type.Integer()),
          historyS: Nullable(Type.Number()),
          parts: Type.Array(
            Type.Object({ partId: Type.String(), partName: Type.String(), count: Type.Integer() }),
          ),
        }),
      ),
    }),
  ),
  proposal: Nullable(
    Type.Object({
      versionId: Type.String({ format: 'uuid' }),
      allocation: Type.Array(NamedLineSchema),
    }),
  ),
  sameFile: Type.Array(
    Type.Object({
      id: Type.String({ format: 'uuid' }),
      createdAt: Type.String({ format: 'date-time' }),
      endedAt: Nullable(Type.String({ format: 'date-time' })),
      outcome: Nullable(Type.String()),
      settled: Type.Boolean(),
    }),
  ),
});

/** Changing what a settled run delivered, and finishing runs that wait for details (M2c spec 4). */
export function runOutcomeRoutes(app: FastifyInstance, deps: RunOutcomeRouteDeps): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const reject = { permission: 'prints.reject' } as const;

  api.get(
    '/api/print-runs/details-count',
    {
      config: { permission: 'rejects.view' },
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
          'Gives a settled run its rejects: the full count of each part that failed, by part id (the objects the printer skipped included), and clears its `details` mark. 400 `reject_above_yield` for more rejects of a part than the run made; 400 `reject_below_skipped` for fewer rejects of a part than the objects the printer skipped (they always count as rejects); 409 `run_not_settled` while the run prints or its plate waits to be cleared; 409 `run_delivered_nothing` for a cancelled or failed run. A run left with no rejects loses its reason.',
        params: IdParams,
        body: Type.Object({
          rejects: Type.Record(Type.String(), Type.Integer({ minimum: 0 })),
          reasonId: Type.Optional(
            Type.Union([Type.Null(), Type.String({ format: 'uuid' })], {
              description:
                'Why they were rejected, one of `GET /api/reject-reasons`; null for no reason, left out for the one the run has. 400 `reject_reason_not_found` for a reason not on the list, unless the run has it already.',
            }),
          ),
        }),
        response: { 200: RunSchema, 400: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        const { rejects, reasonId } = request.body;
        const run = await deps.outcomes.changeRejects(
          request.params.id,
          rejects,
          reasonId === undefined ? {} : { reasonId },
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

  api.put(
    '/api/print-runs/:id/reject-reason',
    {
      config: { ...reject, kiosk: true },
      schema: {
        tags,
        description:
          'Says why the run’s parts were rejected, or takes the reason off with null; the counts and the `details` mark stay. 400 `reject_reason_not_found` for a reason not on the list (`GET /api/reject-reasons`), unless the run has it already; 409 `run_has_no_rejects` for a run with no rejects that waits for no numbers. A kiosk that shows part of the farm gets 404 for a run on a printer it does not show.',
        params: IdParams,
        body: Type.Object({
          reasonId: Type.Union([Type.Null(), Type.String({ format: 'uuid' })]),
        }),
        response: { 200: RunSchema, 400: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const shows = shownBy(request.principal);
      if (shows !== null) {
        const printerId = (await deps.runs.get(id))?.printerId ?? null;
        const view = printerId === null ? null : deps.farm.view(printerId);
        if (view === null || !showsPrinter(shows, view)) {
          return reply.code(404).send(fail('not_found', 'No such run'));
        }
      }
      try {
        const run = await deps.outcomes.setReason(id, request.body.reasonId);
        const [labelled] = await deps.runs.labelled([run]);
        if (labelled === undefined) return reply.code(404).send(fail('not_found', 'No such run'));
        return await runOut(deps, labelled);
      } catch (error) {
        if (!(error instanceof RunOutcomeError)) throw error;
        return reply.code(error.status).send(fail(error.code, error.message));
      }
    },
  );

  api.put(
    '/api/channel-links/:channel/:address/runs/:runId/rejects',
    {
      config: { permission: 'channels.link' },
      schema: {
        tags: ['channels'],
        description:
          'A channel extension gives a run that waits for details its rejects for a linked chat’s person, as `PUT /api/print-runs/{id}/rejects` does: the full count of each part, by part id, the objects the printer skipped included, and the run loses its mark. Only a run that still carries a mark takes them: once its numbers were given elsewhere the answer is 409 `no_details_mark` and nothing changes. 404 `link_not_found` when no person fits the chat (see `actor`) and 404 for an unknown run, 403 when the person lacks `prints.reject`, 400 `reject_above_yield` and `reject_below_skipped` as for a change of rejects.',
        params: Type.Object({
          ...ChatParams.properties,
          runId: Type.String({ format: 'uuid' }),
        }),
        querystring: ActorQuery,
        body: Type.Object({
          rejects: Type.Record(Type.String(), Type.Integer({ minimum: 0 })),
        }),
        response: {
          200: RunSchema,
          400: ErrorBody,
          403: ErrorBody,
          404: ErrorBody,
          409: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const user = await linkedChatUser(
        deps,
        request.params,
        reply,
        'prints.reject',
        request.query.actor,
      );
      if (user === null) return reply;
      try {
        const run = await deps.outcomes.changeRejects(request.params.runId, request.body.rejects, {
          marked: true,
        });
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
        return await deps.outcomes.recount(request.body);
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
          'Says the run’s rejects are right as they are: the run keeps the rejects it has (usually none for a `needs_details` run) and loses its mark. 409 `no_details_mark` for a run with no mark.',
        params: IdParams,
        response: { 200: RunSchema, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        const run = await deps.outcomes.allGood(request.params.id);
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

  api.get(
    '/api/print-runs/:id/bind-options',
    {
      config: reject,
      schema: {
        tags,
        description:
          'What the screen “Bind to a plate” needs for an external run (a print the manager did not start, with no plate version): `plates`, the plates of the printer’s profile with the nearest name to the run’s file name first (`similarity`), each with its versions newest first and the parts they print; `proposal`, the lines a bind gives the run for `versionId` (the nearest plate’s latest version when it is left out), its yields for no order; and `sameFile`, the other ended external runs of the same file on the same printer that have no version, oldest first, which can be bound in the same step. Changes nothing. 404 for an unknown run or version (`version_not_found`); 409 `run_has_version` for a run that has a version already and `run_not_external` for a run the manager started.',
        params: IdParams,
        querystring: Type.Object({ versionId: Type.Optional(Type.String({ format: 'uuid' })) }),
        response: { 200: BindOptionsSchema, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        const options = await deps.outcomes.bindOptions(
          request.params.id,
          request.query.versionId ?? null,
        );
        return {
          plates: options.plates,
          proposal: options.proposal,
          sameFile: options.sameFile.map((run) => ({
            id: run.id,
            createdAt: run.createdAt.toISOString(),
            endedAt: run.reachedAt.ended?.toISOString() ?? null,
            outcome: run.outcome,
            settled: run.settledAt !== null,
          })),
        };
      } catch (error) {
        // Looking refuses nothing as a request.
        if (!(error instanceof RunOutcomeError) || error.status === 400) throw error;
        return reply.code(error.status).send(fail(error.code, error.message));
      }
    },
  );

  api.post(
    '/api/print-runs/:id/bind',
    {
      config: reject,
      schema: {
        tags,
        description:
          'Binds an external run to a plate version: the run gets the version, its yields and their lines for no order. A run whose plate was cleared already keeps `rejects` now (the objects the printer skipped count as rejects); a run that still prints or waits for a clear keeps them until the clear. `alsoRunIds` binds the other ended external runs of the same file on the same printer in the same step, with the mark `check_rejects`, since nobody counted their rejects. The binding is remembered as a file record with the origin `bound`: while the file on the printer keeps its size and time, its next print is a `printer` run of this version. Answers the run. 400 `run_not_same_file` for a run of another file or printer in `alsoRunIds`, `reject_above_yield` for more rejects of a part than it yields; 404 for an unknown run or `version_not_found`; 409 `plate_profile_mismatch` (the plate of the version is for another printer profile than the run’s printer has), `run_has_version`, `run_not_external`, `run_not_ended` (an also-run still prints) and `run_delivered_nothing` (rejects for a cancelled or failed run). Nothing changes on a refusal.',
        params: IdParams,
        body: Type.Object({
          versionId: Type.String({ format: 'uuid' }),
          rejects: Type.Optional(Type.Record(Type.String(), Type.Integer({ minimum: 0 }))),
          alsoRunIds: Type.Optional(Type.Array(Type.String({ format: 'uuid' }), { maxItems: 100 })),
        }),
        response: { 200: RunSchema, 400: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        const run = await deps.outcomes.bind(request.params.id, request.body);
        const [labelled] = await deps.runs.labelled([run]);
        if (labelled === undefined) return reply.code(404).send(fail('not_found', 'No such run'));
        return await runOut(deps, labelled);
      } catch (error) {
        if (!(error instanceof RunOutcomeError)) throw error;
        return reply.code(error.status).send(fail(error.code, error.message));
      }
    },
  );
}
