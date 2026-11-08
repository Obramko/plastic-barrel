import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  type Clock,
  type FarmHooks,
  type FarmRuntime,
  PrinterBusyError,
} from '@plastic-barrel/core';
import {
  NameTakenError,
  type PrinterLogRepository,
  type PrinterRepository,
  type PrintRunRepository,
  type QueueRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import type { PrintBlocks } from '../print-blocks.ts';
import {
  ArchivedPrinter,
  ArchivedPrinterDetail,
  DisplayName,
  ErrorBody,
  IdParams,
  PrinterView,
} from '../schemas.ts';
import { announceQueues } from './queues.ts';

const NotFound = fail('printer_not_found', 'No such printer');

const Archived = Type.Object({
  ...ArchivedPrinterDetail.properties,
  sharedLightsStopped: Type.Array(Type.String(), {
    description: 'Names of the shared lights that lost the printer as their driver.',
  }),
});

const Refused = Type.Object({
  ...ErrorBody.properties,
  state: Type.Optional(
    Type.String({ description: 'What the printer is doing: `heating`, `printing` or `paused`.' }),
  ),
});

/** The archive of printers (printer archive spec): moving a printer in and out, and its list. */
export function archiveRoutes(
  app: FastifyInstance,
  deps: {
    clock: Clock;
    farm: FarmRuntime;
    printers: PrinterRepository;
    printerLog: PrinterLogRepository;
    runs: PrintRunRepository;
    queues: QueueRepository;
    hooks: FarmHooks;
    blocks: Pick<PrintBlocks, 'changed'>;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['archive'];

  api.post(
    '/api/printers/:id/archive',
    {
      config: { permission: 'printers.archive' },
      schema: {
        tags,
        description:
          'Moves a printer from the farm to the archive. It leaves its place, power source, ' +
          'shared files folder and shared lights, its open warnings close and the print blocks ' +
          'set on it are lifted; the oldest printer sharing its folder takes the folder over; ' +
          'its history, measurements, configuration backups and settings stay, and the farm ' +
          'stops talking to it. The answer is the archive entry, plus the names of the shared ' +
          'lights that lost the printer as their driver (`GET /api/printers/{id}/archive-check` ' +
          'tells them beforehand). 409 `printing` while the printer is printing, paused or ' +
          'heating for a print, `printer_has_run` with a run that has not reached `ended` or `unclear`; ' +
          '404 `printer_not_found` for a printer that is not on the farm.',
        params: IdParams,
        response: { 200: Archived, 404: ErrorBody, 409: Refused },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const printer = await deps.printers.get(id);
      if (printer === null) return reply.code(404).send(NotFound);
      const open = await deps.runs.open(id);
      // A printer at work says so itself below, with what it is doing.
      const state = deps.farm.view(id)?.state;
      const working = state === 'heating' || state === 'printing' || state === 'paused';
      if (open !== null && open.state !== 'unclear' && !working) {
        return reply
          .code(409)
          .send(fail('printer_has_run', 'The printer has a run that has not ended'));
      }
      const at = deps.clock.now();
      const served = await deps.queues.servedBy(id);
      let result: Awaited<ReturnType<PrinterRepository['archive']>>;
      try {
        result = await deps.farm.archive(id, () => deps.printers.archive(id, { at }));
      } catch (error) {
        if (error instanceof PrinterBusyError) {
          return reply.code(409).send({ ...fail('printing', error.message), state: error.state });
        }
        throw error;
      }
      if (result === null) return reply.code(404).send(NotFound);
      // The printer is left out of the queues it served, which their lists of printers show.
      await announceQueues(deps.hooks, served, (error, tap) =>
        app.log.error({ err: error, tap }, 'hook failed'),
      );
      for (const sharer of result.folderChanged) await deps.farm.refresh(sharer);
      // The blocks kept in memory are read again, as after a block route.
      for (const blockId of result.liftedBlocks) await deps.blocks.changed(blockId);
      await deps.printerLog.addEvent(
        id,
        { condition: 'archived', subject: request.principal?.username ?? null },
        at,
      );
      const entry = await deps.printers.getArchived(id);
      if (entry === null) return reply.code(404).send(NotFound);
      return { ...entry, sharedLightsStopped: result.sharedLightsStopped };
    },
  );

  api.get(
    '/api/printers/:id/archive-check',
    {
      config: { permission: 'printers.archive' },
      schema: {
        tags,
        description:
          'What archiving the printer would change beyond the printer itself: the names of the ' +
          'shared lights it drives, which stop working until someone chooses another printer ' +
          'for them, and the printer that takes over the files folder it shares with others. ' +
          'Changes nothing. 404 for a printer that is not on the farm.',
        params: IdParams,
        response: {
          200: Type.Object({
            sharedLights: Type.Array(Type.String()),
            folderHeir: Type.Union([Type.String(), Type.Null()]),
          }),
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      if ((await deps.printers.status(id)) !== 'active') return reply.code(404).send(NotFound);
      return {
        sharedLights: await deps.printers.sharedLightsDrivenBy(id),
        folderHeir: await deps.printers.folderHeir(id),
      };
    },
  );

  api.post(
    '/api/archive/printers/:id/restore',
    {
      config: { permission: 'printers.archive' },
      schema: {
        tags,
        description:
          'Brings an archived printer back to the farm under its old name or the `name` given. ' +
          'It comes back with no place, no power source and in no shared light, and the farm ' +
          'treats it as a printer that has never connected, so it needs a check before it can ' +
          'run on its own. 409 `name_taken` when another printer on the farm has the name: ask ' +
          'again with a new `name`. 404 `printer_not_found` for a printer that is not in the ' +
          'archive.',
        params: IdParams,
        body: Type.Object({
          name: Type.Optional(DisplayName),
        }),
        response: {
          200: PrinterView,
          400: ErrorBody,
          404: ErrorBody,
          409: ErrorBody,
          500: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const name = request.body.name?.trim();
      if (name === '') {
        return reply.code(400).send(fail('invalid_request', 'The name is empty'));
      }
      if ((await deps.printers.status(id)) !== 'archived') return reply.code(404).send(NotFound);
      try {
        const restored = await deps.printers.restore(id, name === undefined ? {} : { name });
        if (restored === null) return reply.code(404).send(NotFound);
      } catch (error) {
        if (error instanceof NameTakenError) {
          return reply.code(409).send(fail('name_taken', error.message));
        }
        throw error;
      }
      await deps.farm.reload(id);
      // The printer serves its queues again, which the lists of printers per queue show.
      await announceQueues(
        deps.hooks,
        (await deps.queues.list())
          .filter((queue) => queue.printerIds.includes(id))
          .map((queue) => queue.id),
        (error, tap) => app.log.error({ err: error, tap }, 'hook failed'),
      );
      await deps.printerLog.addEvent(
        id,
        { condition: 'restored', subject: request.principal?.username ?? null },
        deps.clock.now(),
      );
      const view = deps.farm.view(id);
      if (view === null) {
        return reply
          .code(500)
          .send(fail('printer_not_started', 'Printer was restored but did not start'));
      }
      return view;
    },
  );

  api.get(
    '/api/archive/printers',
    {
      config: { permission: 'printers.view' },
      schema: {
        tags,
        description: 'The archived printers, the latest archived first.',
        response: { 200: Type.Array(ArchivedPrinter) },
      },
    },
    async () => deps.printers.listArchived(),
  );

  api.get(
    '/api/archive/printers/:id',
    {
      config: { permission: 'printers.view' },
      schema: {
        tags,
        description:
          'One archived printer with what the archive still holds of it: the number of log ' +
          'entries, bed measurements and configuration versions. Read those with the routes ' +
          'that serve them for a printer on the farm. 404 `printer_not_found` for a printer ' +
          'that is not in the archive.',
        params: IdParams,
        response: { 200: ArchivedPrinterDetail, 404: ErrorBody },
      },
    },
    async (request, reply) =>
      (await deps.printers.getArchived(request.params.id)) ?? reply.code(404).send(NotFound),
  );
}
