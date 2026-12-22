import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  type Clock,
  callSafely,
  type FarmHooks,
  type FarmRuntime,
  nextChangeSlot,
  type StopCause,
} from '@plastic-barrel/core';
import type { LabelledRun, PrintRunRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import type { MoonrakerDispatcher } from '../dispatcher.ts';
import { ErrorBody, fail } from '../errors.ts';
import { shownBy, showsPrinter } from '../kiosk-shows.ts';
import { type PauseChangeDeps, pauseChangeDetails } from '../pause-change.ts';
import { type PrinterStarts, StartConflict } from '../print-start.ts';
import { StopCauseSchema } from '../schemas.ts';
import type { StopExplanations } from '../stop-explanations.ts';
import { SpoolId, SpoolRefused, sendSpoolPut } from './spools.ts';

export interface PrintRunDeps extends PauseChangeDeps {
  runs: PrintRunRepository;
  dispatcher: MoonrakerDispatcher;
  printStarts: PrinterStarts;
  farm: FarmRuntime;
  hooks: FarmHooks;
  clock: Clock;
  stopExplanations: Pick<StopExplanations, 'causesOf'>;
  onHookError: (error: unknown, tap: string) => void;
}

const tags = ['print runs'];
const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) =>
  Type.Union([schema, Type.Null()]);
const DateTime = Type.String({ format: 'date-time' });
const IdParams = Type.Object({ id: Type.String({ format: 'uuid' }) });

/** A filament a person entered by hand; null for a spool of Spoolman. */
export const Manual = Nullable(
  Type.Object({
    material: Type.String(),
    colour: Type.String(),
    remainingG: Nullable(Type.Number()),
    initialG: Nullable(Type.Number()),
  }),
);

export const RunSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  printerId: Nullable(Type.String({ format: 'uuid' })),
  printerName: Type.String(),
  versionId: Nullable(Type.String({ format: 'uuid' })),
  uploadId: Nullable(
    Type.String({
      format: 'uuid',
      description:
        'The one-off file the run printed (plain printing 5.1), kept after the file is linked to a plate or deleted; null for any other run.',
    }),
  ),
  uploadKept: Type.Boolean({
    description:
      'Whether the farm still keeps the one-off file as one, so **Repeat** can print it again (plain printing 5.4); false for a run of no one-off file and once the file is deleted or linked to a plate.',
  }),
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
  stopCause: Type.Union([StopCauseSchema, Type.Null()], {
    description:
      'Why the printer stopped, for a failed run the farm can explain (`GET /api/print-runs/{id}/explanation`); null for any other run.',
  }),
  yields: Type.Record(Type.String(), Type.Integer()),
  allocation: Type.Array(
    Type.Object({
      orderId: Nullable(Type.String()),
      orderName: Nullable(Type.String()),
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
  spoolChanges: Type.Array(
    Type.Object({
      slot: Type.Integer(),
      at: DateTime,
      spoolId: Nullable(Type.String()),
      filamentId: Nullable(Type.String()),
      manual: Manual,
    }),
    { description: 'The spools its slots changed to during the print, in order.' },
  ),
  overrides: Type.Object({
    block: Nullable(Type.Object({ id: Type.String(), note: Type.String() })),
    overBudget: Type.Boolean(),
    strayHeat: Type.Optional(Type.Boolean()),
    inRepair: Type.Optional(
      Type.Boolean({ description: 'A person started it on a printer out of service.' }),
    ),
  }),
  rejects: Type.Record(Type.String(), Type.Integer(), {
    description:
      'How many of each part failed, by part id; a part left out has none. After the run settles it holds the full count, the objects the printer skipped included.',
  }),
  rejectReasonId: Nullable(
    Type.String({
      format: 'uuid',
      description:
        'Why its parts were rejected, one of `GET /api/reject-reasons`; null when nobody said.',
    }),
  ),
  excludedParts: Type.Record(Type.String(), Type.Integer(), {
    description:
      "How many of each part the printer skipped during the run (Klipper `exclude_object`), by part id, counted through the objects of the run's version; objects the version does not know or maps to no part are left out. Before the run settles these are not in `rejects` yet; once it settles `rejects` holds them.",
  }),
  details: Nullable(
    Type.String({
      description:
        '`needs_details` (a person said some parts are rejected and has not said how many; nothing has landed) or `check_rejects` (the manager recovered the numbers and a person should confirm them); null when the run waits for nothing.',
    }),
  ),
  reachedAt: Type.Record(Type.String(), DateTime),
  settledAt: Nullable(DateTime),
  createdAt: DateTime,
  upload: Nullable(
    Type.Object(
      { sentBytes: Type.Integer(), totalBytes: Type.Integer() },
      { description: 'How far the file got, while the run is `uploading`.' },
    ),
  ),
  changesPassed: Type.Integer({ description: 'Filament changes at a pause the print went past.' }),
  pauseChange: Nullable(
    Type.Object(
      {
        index: Type.Integer({ description: 'Which change, from 0.' }),
        total: Type.Integer(),
        toSlot: Type.Integer(),
        profile: Nullable(
          Type.Object({
            id: Type.String({ format: 'uuid' }),
            name: Type.String(),
            material: Type.String(),
          }),
        ),
        roles: Type.Array(Type.String(), { description: 'The colours of the parts it prints.' }),
        grams: Nullable(Type.Number()),
      },
      {
        description:
          'The filament change the print waits at, with what to load (M2b spec 6.1); null at any other time, a runout included.',
      },
    ),
  ),
});

export async function runOut(
  deps: PrintRunDeps,
  run: LabelledRun,
  causes?: ReadonlyMap<string, StopCause>,
) {
  const stops = causes ?? (await deps.stopExplanations.causesOf([run]));
  return {
    ...run,
    stopCause: stops.get(run.id) ?? null,
    uploadId: run.uploadId ?? null,
    rejectReasonId: run.rejectReasonId ?? null,
    pauseChange: await pauseChangeDetails(deps, run),
    spoolChanges: run.spoolChanges.map((change) => ({
      ...change,
      at: change.at.toISOString(),
    })),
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
      config: { ...signedIn, kiosk: true },
      schema: {
        tags,
        description:
          'Print runs, newest first, narrowed by `printerId`, `versionId`, `plateId` and `orderId`; a run counts for an order when a line of its allocation does. `open=true` gives the runs not yet ended instead; `waiting=true` gives, for each printer, the run whose plate waits to be cleared (its newest ended run, whatever its outcome, while it has not settled), whose id a clear names (`POST /api/printers/plate-cleared`). `details=any` gives the runs that carry a `details` mark, newest first: those that wait for the numbers of their rejects (`needs_details`) and those whose recovered rejects wait for a check (`check_rejects`); it needs `rejects.view`. `rejected=true` gives only runs that rejected parts and needs `rejects.view` too.',
        querystring: Type.Object({
          printerId: Type.Optional(Type.String({ format: 'uuid' })),
          versionId: Type.Optional(Type.String({ format: 'uuid' })),
          plateId: Type.Optional(Type.String({ format: 'uuid' })),
          orderId: Type.Optional(Type.String({ format: 'uuid' })),
          open: Type.Optional(Type.Boolean()),
          waiting: Type.Optional(Type.Boolean()),
          details: Type.Optional(Type.Literal('any')),
          rejected: Type.Optional(Type.Boolean()),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
        }),
        response: { 200: Type.Array(RunSchema), 403: ErrorBody },
      },
    },
    async (request, reply) => {
      const { open, waiting, details, limit, ...filter } = request.query;
      // The "Needs details" list has a permission of its own (spec 6.2c); the rest stays open.
      const rejects = details === 'any' || filter.rejected === true;
      if (rejects && request.principal?.permissions.has('rejects.view') !== true) {
        return reply.code(403).send(fail('missing_permission', 'Missing permission rejects.view'));
      }
      const runs =
        open === true
          ? await deps.runs.openRuns()
          : waiting === true
            ? await deps.runs.waitingForClear()
            : details === 'any'
              ? await deps.runs.withDetails()
              : await deps.runs.list({ limit: limit ?? 50, ...filter });
      // A kiosk that shows part of the farm reads the runs of its own printers only.
      const shows = shownBy(request.principal);
      const seen =
        shows === null
          ? runs
          : runs.filter((run) => {
              const view = run.printerId === null ? null : deps.farm.view(run.printerId);
              return view !== null && showsPrinter(shows, view);
            });
      const labelled = await deps.runs.labelled(seen);
      const causes = await deps.stopExplanations.causesOf(labelled);
      return Promise.all(labelled.map((run) => runOut(deps, run, causes)));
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
    '/api/print-runs/:id/next-spool',
    {
      // Choosing the spool on a printer is `printers.operate`, at a pause too; it resumes nothing.
      config: { permission: ['printers.operate', 'prints.start'], kiosk: true },
      schema: {
        tags,
        description:
          'The spool for the slot a filament change leads to (M2b spec 6.1): it goes on the printer and into the run as a change of that slot. A second answer during the same pause replaces the first. `manual` records a filament entered by hand. 409 `not_at_change` when the print waits for no change; as `PUT /api/printers/{id}/filament` for a spool on another printer; 503 `spoolman_unreachable` when Spoolman cannot be asked. It resumes nothing. A kiosk that shows part of the farm gets 404 `printer_not_found` for a run on a printer it does not show.',
        params: IdParams,
        body: Type.Union([
          Type.Object({
            spoolId: SpoolId,
            takeFromPrinterId: Type.Optional(Type.String({ format: 'uuid' })),
          }),
          Type.Object({
            manual: Type.Object({
              material: Type.String({ minLength: 1, maxLength: 40 }),
              colour: Type.String({ minLength: 1, maxLength: 40 }),
              remainingG: Nullable(Type.Number({ minimum: 0 })),
              initialG: Type.Optional(Nullable(Type.Number({ minimum: 0 }))),
            }),
          }),
        ]),
        response: { 204: Type.Null(), 404: ErrorBody, 409: SpoolRefused, 503: ErrorBody },
      },
    },
    async (request, reply) => {
      const { farm, runs, plates, clock } = deps;
      const run = await runs.get(request.params.id);
      if (run === null) return reply.code(404).send(fail('not_found', 'No such run'));
      const shows = shownBy(request.principal);
      if (shows !== null) {
        const view = run.printerId === null ? null : farm.view(run.printerId);
        if (view === null || !showsPrinter(shows, view)) {
          return reply.code(404).send(fail('printer_not_found', 'No such printer'));
        }
      }
      const version = run.versionId === null ? null : await plates.version(run.versionId);
      if (!run.atChange || run.state !== 'paused' || run.printerId === null || version === null) {
        return reply
          .code(409)
          .send(fail('not_at_change', 'The print waits for no filament change'));
      }
      const { body } = request;
      const now = clock.now();
      const slot = nextChangeSlot(run, version);
      if ('manual' in body) {
        const manual = {
          material: body.manual.material,
          colour: body.manual.colour,
          remainingG: body.manual.remainingG,
          initialG: body.manual.initialG ?? null,
        };
        const view = await farm.changeFilament(run.printerId, manual);
        if (view === null) return reply.code(404).send(fail('not_found', 'No such printer'));
        const change = { slot, at: now, spoolId: null, filamentId: null, manual };
        await runs.pickForChange(run.id, change, run.reachedAt.paused ?? now);
      } else {
        const put = await farm.setSpool(run.printerId, body.spoolId, body.takeFromPrinterId);
        if (put === null) return reply.code(404).send(fail('not_found', 'No such printer'));
        if (!put.ok) return sendSpoolPut(reply, put);
        const change = {
          slot,
          at: now,
          spoolId: body.spoolId,
          filamentId: put.view.spool?.id === body.spoolId ? put.view.spool.filamentId : null,
          manual: null,
        };
        await runs.pickForChange(run.id, change, run.reachedAt.paused ?? now);
      }
      await callSafely(
        deps.hooks.runChanged,
        { runId: run.id, printerId: run.printerId },
        deps.onHookError,
      );
      return reply.code(204).send(null);
    },
  );

  api.post(
    '/api/print-runs/:id/not-a-change',
    {
      config: start,
      schema: {
        tags,
        description:
          'A person says the print’s pause is no filament change (M2b spec 6.1), such as a pause to look at it: the run stops asking for filament and the change stays ahead. 409 `not_at_change` when it waits for no change.',
        params: IdParams,
        response: { 204: Type.Null(), 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const run = await deps.runs.get(request.params.id);
      if (run === null) return reply.code(404).send(fail('not_found', 'No such run'));
      if (!run.atChange || run.state !== 'paused') {
        return reply
          .code(409)
          .send(fail('not_at_change', 'The print waits for no filament change'));
      }
      await deps.runs.declineChange(run.id);
      await callSafely(
        deps.hooks.runChanged,
        { runId: run.id, printerId: run.printerId },
        deps.onHookError,
      );
      return reply.code(204).send(null);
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
