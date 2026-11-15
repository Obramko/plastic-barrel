import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  type Actor,
  effectiveSettings,
  type FarmRuntime,
  type SpoolPut,
  type SpoolRefusal,
} from '@plastic-barrel/core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { ErrorBody, IdParams, PrinterView } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';

/** Why "spool replaced" changed nothing, as the API answers it. */
const REFUSALS: Record<SpoolRefusal, ReturnType<typeof fail>> = {
  no_filament_known: fail('no_filament_known', 'The printer has no known filament to replace'),
  no_unused_spool: fail('no_unused_spool', 'Spoolman has no unused spool of this filament left'),
  spoolman_unreachable: fail('spoolman_unreachable', 'Spoolman cannot be reached'),
};

const Grams = Type.Union([Type.Number({ minimum: 0, maximum: 100_000 }), Type.Null()]);
export const SpoolId = Type.String({
  pattern: '^[1-9][0-9]{0,15}$',
  description: "A spool's number in the farm's Spoolman.",
});
/** A refusal that names the printer the spool is on. */
export const SpoolRefused = Type.Object({
  ...ErrorBody.properties,
  printer: Type.Optional(Type.Object({ id: Type.String({ format: 'uuid' }), name: Type.String() })),
});

/** Answers a refused spool change; null when the spool was put on. */
export function sendSpoolPut(reply: FastifyReply, result: Exclude<SpoolPut, { ok: true }>) {
  if (result.reason === 'spoolman_unreachable') {
    return reply.code(503).send(REFUSALS.spoolman_unreachable);
  }
  const error =
    result.reason === 'spool_printing'
      ? `${result.printer.name} prints from this spool`
      : `The spool is on ${result.printer.name}`;
  return reply.code(409).send({ ...fail(result.reason, error), printer: result.printer });
}

/**
 * "Spool replaced" for a printer: a new, full spool of the same filament is on it, and the farm
 * picks the spool. Answers the printer as it is now, or 404 for a printer that does not exist, 409
 * when the filament is not known or Spoolman has no unused spool, 503 when Spoolman cannot be asked.
 */
export async function replaceSpoolFor(
  deps: { farm: FarmRuntime; settings: SettingsService },
  printerId: string,
  actor: Actor,
  reply: FastifyReply,
) {
  const { fullSpoolG } = effectiveSettings(await deps.settings.farm(), {});
  const result = await deps.farm.replaceSpool(printerId, fullSpoolG, actor);
  if (result === null) return reply.code(404).send(fail('printer_not_found', 'No such printer'));
  if (result.ok) return result.view as never;
  return reply
    .code(result.reason === 'spoolman_unreachable' ? 503 : 409)
    .send(REFUSALS[result.reason]);
}

/**
 * "No" to "Spool replaced?" (spec 4.5.16): the spool that ran out stays the printer's. Answers the
 * printer as it is now, 404 for a printer that does not exist, 409 `no_spool_question` when nothing
 * is asked about it.
 */
export async function keepSpoolFor(
  deps: { farm: FarmRuntime },
  printerId: string,
  reply: FastifyReply,
) {
  if (deps.farm.view(printerId) === null) {
    return reply.code(404).send(fail('printer_not_found', 'No such printer'));
  }
  if (!(await deps.farm.settleSpoolQuestion(printerId, 'spool_kept'))) {
    return reply
      .code(409)
      .send(fail('no_spool_question', 'Nothing asks whether the spool was replaced'));
  }
  return deps.farm.view(printerId) as never;
}

/**
 * The filament on a printer (scheduler spec 8, spec 4.5.5, I18): "spool replaced", and a filament
 * entered by hand for a printer without Spoolman. Nothing here sends a command to a printer.
 */
export function spoolRoutes(
  app: FastifyInstance,
  deps: { farm: FarmRuntime; settings: SettingsService },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['printers'];
  const NotFound = fail('printer_not_found', 'No such printer');

  api.post(
    '/api/printers/:id/spool-replaced',
    {
      config: { permission: 'printers.operate', kiosk: true },
      schema: {
        tags,
        description:
          'Someone put a new, full spool of the same filament on the printer (spec 4.5.5). With ' +
          'Spoolman, the oldest unused spool of that filament that no other printer holds ' +
          'becomes the printer’s active spool in Spoolman, which tracks it from then on. A ' +
          'filament entered by hand counts as full: its initial weight when known, else the ' +
          'farm’s `fullSpoolG`. 409 `no_filament_known` when the printer has no Spoolman spool ' +
          'and no filament entered by hand; 409 `no_unused_spool` when Spoolman has no unused ' +
          'spool of the filament left; 503 `spoolman_unreachable` when Spoolman cannot be asked. ' +
          'With `spoolId`, that spool, the one the person put on, becomes the active spool ' +
          'instead; a spool active on another printer answers 409 `spool_on_other_printer`.',
        params: IdParams,
        body: Type.Object({ spoolId: Type.Optional(SpoolId) }),
        response: { 200: PrinterView, 404: ErrorBody, 409: SpoolRefused, 503: ErrorBody },
      },
      // Without a body the farm picks the spool, as before the spool picker.
      preValidation: async (request) => {
        request.body ??= {};
      },
    },
    async (request, reply) => {
      if (deps.farm.view(request.params.id) === null) return reply.code(404).send(NotFound);
      const spoolId = request.body.spoolId;
      if (spoolId !== undefined) {
        const put = await deps.farm.setSpool(request.params.id, spoolId);
        if (put === null) return reply.code(404).send(NotFound);
        if (put.ok) return put.view as never;
        return sendSpoolPut(reply, put);
      }
      return replaceSpoolFor(
        deps,
        request.params.id,
        { userId: request.principal?.userId ?? null, via: 'web' },
        reply,
      );
    },
  );

  api.post(
    '/api/printers/:id/spool-kept',
    {
      config: { permission: 'printers.operate', kiosk: true },
      schema: {
        tags,
        description:
          '"No" to "Spool replaced?" (spec 4.5.16): a print resumed after a runout and the spool ' +
          'that ran out is still on the printer. Closes the question and changes nothing in ' +
          'Spoolman. 409 `no_spool_question` when nothing is asked about the printer. "Yes" is ' +
          '`POST /api/printers/{id}/spool-replaced`, or any other spool change.',
        params: IdParams,
        response: { 200: PrinterView, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => keepSpoolFor(deps, request.params.id, reply),
  );

  api.put(
    '/api/printers/:id/filament',
    {
      config: { permission: 'printers.operate' },
      schema: {
        tags,
        description:
          'Sets the filament loaded on a printer by hand, for a farm without Spoolman (I18): ' +
          'material, colour and, when known, the grams left and a full spool’s weight. It wins ' +
          'over the Spoolman spool. `filament: null` forgets it, so the Spoolman spool applies again. ' +
          'With `spoolId` instead, that spool of the farm’s Spoolman becomes the printer’s active ' +
          'spool (M2a spec 2.9). A spool active on another printer answers 409 ' +
          '`spool_on_other_printer` with that printer, unless `takeFromPrinterId` names it: then ' +
          'that printer is left without a spool first, or 409 `spool_printing` while it heats, ' +
          'prints or is paused. 503 `spoolman_unreachable` when Spoolman cannot be asked.',
        params: IdParams,
        body: Type.Union([
          Type.Object({
            filament: Type.Union([
              Type.Object({
                material: Type.String({ minLength: 1, maxLength: 40 }),
                colour: Type.String({ minLength: 1, maxLength: 40 }),
                remainingG: Grams,
                initialG: Type.Optional(Grams),
              }),
              Type.Null(),
            ]),
          }),
          Type.Object({
            spoolId: SpoolId,
            takeFromPrinterId: Type.Optional(Type.String({ format: 'uuid' })),
          }),
        ]),
        response: { 200: PrinterView, 404: ErrorBody, 409: SpoolRefused, 503: ErrorBody },
      },
    },
    async (request, reply) => {
      if ('spoolId' in request.body) {
        const { spoolId, takeFromPrinterId } = request.body;
        const put = await deps.farm.setSpool(request.params.id, spoolId, takeFromPrinterId);
        if (put === null) return reply.code(404).send(NotFound);
        if (put.ok) return put.view as never;
        return sendSpoolPut(reply, put);
      }
      const body = request.body.filament;
      const view = await deps.farm.changeFilament(
        request.params.id,
        body === null
          ? null
          : {
              material: body.material,
              colour: body.colour,
              remainingG: body.remainingG,
              initialG: body.initialG ?? null,
            },
      );
      if (view === null) return reply.code(404).send(NotFound);
      return view as never;
    },
  );
}
