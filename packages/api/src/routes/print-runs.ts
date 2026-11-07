import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { LabelledRun, PrintRunRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import type { MoonrakerDispatcher } from '../dispatcher.ts';
import { ErrorBody, fail } from '../errors.ts';
import { type PrinterStarts, StartConflict } from '../print-start.ts';

interface PrintRunDeps {
  runs: PrintRunRepository;
  dispatcher: MoonrakerDispatcher;
  printStarts: PrinterStarts;
}

const tags = ['print runs'];
const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) =>
  Type.Union([schema, Type.Null()]);
const DateTime = Type.String({ format: 'date-time' });
const IdParams = Type.Object({ id: Type.String({ format: 'uuid' }) });

const Manual = Nullable(
  Type.Object({
    material: Type.String(),
    colour: Type.String(),
    remainingG: Nullable(Type.Number()),
    initialG: Nullable(Type.Number()),
  }),
);

const RunSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  printerId: Nullable(Type.String({ format: 'uuid' })),
  printerName: Type.String(),
  versionId: Nullable(Type.String({ format: 'uuid' })),
  plate: Nullable(
    Type.Object({
      id: Type.String({ format: 'uuid' }),
      name: Type.String(),
      versionNumber: Type.Integer(),
    }),
  ),
  source: Type.String(),
  startedBy: Nullable(Type.String({ format: 'uuid' })),
  startedByName: Nullable(Type.String()),
  path: Nullable(Type.String()),
  jobId: Nullable(Type.String()),
  state: Type.String({
    description:
      '`waiting_for_power`, `uploading`, `preheating`, `starting`, `printing`, `paused`, `ended` or `unclear` (M2b spec 4.1).',
  }),
  outcome: Nullable(Type.String({ description: '`complete`, `cancelled` or `error`.' })),
  reason: Nullable(Type.String()),
  yields: Type.Record(Type.String(), Type.Integer()),
  allocation: Type.Array(
    Type.Object({
      orderId: Nullable(Type.String()),
      orderName: Nullable(Type.String()),
      batchId: Nullable(Type.String()),
      batchNumber: Nullable(Type.Integer()),
      partId: Type.String(),
      partName: Type.String(),
      count: Type.Integer(),
    }),
  ),
  slots: Type.Array(
    Type.Object({
      slot: Type.Integer(),
      spoolId: Nullable(Type.String()),
      filamentId: Nullable(Type.String()),
      manual: Manual,
    }),
  ),
  overrides: Type.Object({
    block: Nullable(Type.Object({ id: Type.String(), note: Type.String() })),
    overBudget: Type.Boolean(),
    strayHeat: Type.Optional(Type.Boolean()),
  }),
  reachedAt: Type.Record(Type.String(), DateTime),
  settledAt: Nullable(DateTime),
  createdAt: DateTime,
  upload: Nullable(
    Type.Object(
      { sentBytes: Type.Integer(), totalBytes: Type.Integer() },
      { description: 'How far the file got, while the run is `uploading`.' },
    ),
  ),
});

function runOut(deps: PrintRunDeps, run: LabelledRun) {
  return {
    ...run,
    spoolChanges: undefined,
    reachedAt: Object.fromEntries(
      Object.entries(run.reachedAt).map(([state, at]) => [state, at.toISOString()]),
    ),
    settledAt: run.settledAt?.toISOString() ?? null,
    createdAt: run.createdAt.toISOString(),
    upload: run.state === 'uploading' ? deps.dispatcher.uploadReport(run.id) : null,
  };
}

/** Reading print runs and answering for them (M2b spec 4 and 5.7). */
export function printRunRoutes(app: FastifyInstance, deps: PrintRunDeps): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const signedIn = { permission: 'authenticated' } as const;
  const start = { permission: 'prints.start' } as const;

  api.get(
    '/api/print-runs',
    {
      config: signedIn,
      schema: {
        tags,
        description:
          'Print runs, newest first: those of a printer with `printerId`, or the runs not yet ended with `open=true`.',
        querystring: Type.Object({
          printerId: Type.Optional(Type.String({ format: 'uuid' })),
          open: Type.Optional(Type.Boolean()),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
        }),
        response: { 200: Type.Array(RunSchema) },
      },
    },
    async (request) => {
      const { printerId, open, limit } = request.query;
      const runs =
        open === true
          ? await deps.runs.openRuns()
          : await deps.runs.list({
              limit: limit ?? 50,
              ...(printerId === undefined ? {} : { printerId }),
            });
      const labelled = await deps.runs.labelled(runs);
      return labelled.map((run) => runOut(deps, run));
    },
  );

  api.get(
    '/api/print-runs/:id',
    {
      config: signedIn,
      schema: {
        tags,
        description: 'One print run; a run in `uploading` carries how far its file got.',
        params: IdParams,
        response: { 200: RunSchema, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const run = await deps.runs.get(request.params.id);
      if (run === null) return reply.code(404).send(fail('not_found', 'No such run'));
      const [labelled] = await deps.runs.labelled([run]);
      if (labelled === undefined) return reply.code(404).send(fail('not_found', 'No such run'));
      return runOut(deps, labelled);
    },
  );

  api.post(
    '/api/print-runs/:id/cancel',
    {
      config: start,
      schema: {
        tags,
        description:
          'Stops a start that has not reached `starting`, switching off the heaters the farm turned on. 409 `too_late` after it; the print is then the printer’s (M2b spec 5.7).',
        params: IdParams,
        response: { 204: Type.Null(), 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        await deps.printStarts.cancel(request.params.id, request.principal?.userId ?? '');
        return reply.code(204).send(null);
      } catch (error) {
        if (!(error instanceof StartConflict)) throw error;
        const body = fail(error.code, error.message);
        return error.code === 'not_found' ? reply.code(404).send(body) : reply.code(409).send(body);
      }
    },
  );

  api.post(
    '/api/print-runs/:id/resolve',
    {
      config: start,
      schema: {
        tags,
        description:
          'A person’s answer to an unclear start (M2b plan R11): `printing: true` when it runs, `false` ends the run `error` with no parts. 409 `not_unclear` for any other run.',
        params: IdParams,
        body: Type.Object({ printing: Type.Boolean() }),
        response: { 204: Type.Null(), 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        await deps.printStarts.resolveUnclear(
          request.params.id,
          request.body.printing,
          request.principal?.userId ?? '',
        );
        return reply.code(204).send(null);
      } catch (error) {
        if (!(error instanceof StartConflict)) throw error;
        const body = fail(error.code, error.message);
        return error.code === 'not_found' ? reply.code(404).send(body) : reply.code(409).send(body);
      }
    },
  );
}
