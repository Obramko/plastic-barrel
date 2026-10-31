import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { effectiveSettings, type FarmRuntime, type SpoolRefusal } from '@plastic-barrel/core';
import type { FastifyInstance } from 'fastify';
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
      config: { permission: 'printers.operate' },
      schema: {
        tags,
        description:
          'Someone put a new, full spool of the same filament on the printer (spec 4.5.5). With ' +
          'Spoolman, the oldest unused spool of that filament that no other printer holds ' +
          'becomes the printer’s active spool in Spoolman, which tracks it from then on. A ' +
          'filament entered by hand counts as full: its initial weight when known, else the ' +
          'farm’s `fullSpoolG`. 409 `no_filament_known` when the printer has no Spoolman spool ' +
          'and no filament entered by hand; 409 `no_unused_spool` when Spoolman has no unused ' +
          'spool of the filament left; 503 `spoolman_unreachable` when Spoolman cannot be asked.',
        params: IdParams,
        response: { 200: PrinterView, 404: ErrorBody, 409: ErrorBody, 503: ErrorBody },
      },
    },
    async (request, reply) => {
      if (deps.farm.view(request.params.id) === null) return reply.code(404).send(NotFound);
      const { fullSpoolG } = effectiveSettings(await deps.settings.farm(), {});
      const result = await deps.farm.replaceSpool(request.params.id, fullSpoolG);
      if (result === null) return reply.code(404).send(NotFound);
      if (result.ok) return result.view as never;
      return reply
        .code(result.reason === 'spoolman_unreachable' ? 503 : 409)
        .send(REFUSALS[result.reason]);
    },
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
          'over the Spoolman spool. `filament: null` forgets it, so the Spoolman spool applies again.',
        params: IdParams,
        body: Type.Object({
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
        response: { 200: PrinterView, 404: ErrorBody },
      },
    },
    async (request, reply) => {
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
