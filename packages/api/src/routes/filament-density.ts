import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  type ArchivedSpool,
  type Clock,
  type DensityCorrection,
  filamentDensityHistory,
  type PrinterDensity,
  type SpoolmanFilament,
} from '@plastic-barrel/core';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import type { PrinterDensities } from '../printer-densities.ts';
import { ErrorBody } from '../schemas.ts';
import type { ServerSpoolmanDirectory } from '../spoolman-directory.ts';
import { SpoolmanStatusSchema } from './colours.ts';

const Density = Type.Number({ exclusiveMinimum: 0, maximum: 30, description: 'g/cm³.' });

const FilamentDensitySchema = Type.Object({
  id: Type.String({ description: "The filament's id in the farm's Spoolman." }),
  name: Type.String(),
  vendor: Type.Union([Type.String(), Type.Null()]),
  material: Type.String(),
  colourHex: Type.Union([Type.String(), Type.Null()], {
    description: '`#rrggbb`; null for none and for a filament of several colours.',
  }),
  multiColourHexes: Type.Union([Type.Array(Type.String()), Type.Null()]),
  multiColourKind: Type.Union([Type.Literal('coaxial'), Type.Literal('longitudinal'), Type.Null()]),
  density: Type.Union([Type.Number(), Type.Null()], {
    description: 'The density in Spoolman, g/cm³; null when Spoolman has none.',
  }),
  historyDensity: Type.Union([Type.Number(), Type.Null()], {
    description:
      'The median density of the used-up (archived) spools kept, to three decimals; null without any.',
  }),
  spools: Type.Integer({ description: 'How many spools `historyDensity` comes from.' }),
  discarded: Type.Integer({
    description:
      'Archived spools left out: no weight or no use recorded, in use while the farm changed the density, or more than 15 % away from the density in Spoolman.',
  }),
  correctable: Type.Boolean({
    description:
      'Whether `POST …/density` takes `historyDensity`: it comes from 2 spools or more and differs from the density in Spoolman by 2 % or more.',
  }),
  printers: Type.Array(
    Type.Object({
      printerId: Type.String({ format: 'uuid' }),
      density: Type.Number({
        description:
          'The median density of the used-up spools that stood on this printer alone, to three decimals: what the length this printer reports weighs, its extruder and flow included.',
      }),
      spools: Type.Integer({ description: 'How many spools it comes from, at least 2.' }),
    }),
    {
      description:
        "The filament's density on each printer that has one (density per printer), ordered by printer id. The farm's runout forecast counts a spool that stood on that printer alone at it.",
    },
  ),
});

/** Where the farm writes the corrections it made, and reads them back. */
export interface DensityCorrectionLog {
  list(): Promise<DensityCorrection[]>;
  record(correction: DensityCorrection & { by: string }): Promise<void>;
}

function row(
  filament: SpoolmanFilament,
  archived: readonly ArchivedSpool[],
  corrections: readonly DensityCorrection[],
  printers: readonly PrinterDensity[],
) {
  const own = archived.filter((spool) => spool.filamentId === filament.id);
  const density = filament.density ?? null;
  const history = filamentDensityHistory(density, own, corrections);
  return {
    id: filament.id,
    name: filament.name,
    vendor: filament.vendor,
    material: filament.material,
    colourHex: filament.colourHex,
    multiColourHexes: filament.multiColourHexes,
    multiColourKind: filament.multiColourKind,
    density,
    historyDensity: history.density,
    spools: history.spools,
    discarded: history.discarded,
    correctable: history.correctable,
    printers: printers.map(({ printerId, density, spools }) => ({ printerId, density, spools })),
  };
}

/**
 * Filament density from the farm's used-up spools (spec 12.3, step 1): everyone signed in reads it,
 * `filaments.density` writes the history's density to Spoolman, the only write the farm makes there.
 */
export function filamentDensityRoutes(
  app: FastifyInstance,
  deps: {
    spoolman: ServerSpoolmanDirectory;
    corrections: DensityCorrectionLog;
    printerDensities: Pick<PrinterDensities, 'byFilament'>;
    clock: Clock;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['filaments'];

  async function rows() {
    const [filaments, archived, corrections, printers] = await Promise.all([
      deps.spoolman.filaments(),
      deps.spoolman.archivedSpools(),
      deps.corrections.list(),
      deps.printerDensities.byFilament(),
    ]);
    return {
      filaments,
      rows: (filaments ?? []).map((filament) =>
        row(filament, archived ?? [], corrections, printers?.get(filament.id) ?? []),
      ),
    };
  }

  api.get(
    '/api/spoolman/filament-density',
    {
      config: { permission: 'catalog.view' },
      schema: {
        tags,
        description:
          "Each of the farm's Spoolman filaments with its density in Spoolman and the density its used-up (archived) spools give. Spoolman keeps a spool's use as grams turned from length at the density of that moment, so a spool's own density is its initial weight × the density it was counted at ÷ its used weight; the farm remembers the densities it wrote to know which one that was. Answers 200 while Spoolman is down, with the last lists.",
        response: {
          200: Type.Object({
            spoolman: SpoolmanStatusSchema,
            filaments: Type.Array(FilamentDensitySchema),
          }),
        },
      },
    },
    async () => {
      const { rows: filaments } = await rows();
      return { spoolman: deps.spoolman.status(), filaments };
    },
  );

  api.post(
    '/api/spoolman/filaments/:id/density',
    {
      config: { permission: 'filaments.density' },
      schema: {
        tags,
        description:
          "Writes the density the filament's used-up spools give to the farm's Spoolman (`PATCH /api/v1/filament/{id}` with only `density`), then reads Spoolman again. `density` is the value the person confirmed: 409 `density_changed` when the history now gives another one, 409 `density_not_correctable` when it offers no correction, 400 `unknown_filament` for a filament Spoolman does not list, 503 `spoolman_unreachable` when Spoolman did not take it. Answers the filament as `GET /api/spoolman/filament-density` lists it.",
        params: Type.Object({ id: Type.String({ pattern: '^[1-9][0-9]{0,15}$' }) }),
        body: Type.Object({ density: Density }),
        response: { 200: FilamentDensitySchema, 400: ErrorBody, 409: ErrorBody, 503: ErrorBody },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const before = await rows();
      if (before.filaments === null) {
        return reply
          .code(503)
          .send(fail('spoolman_unreachable', 'The farm has no list of Spoolman filaments'));
      }
      const current = before.rows.find((entry) => entry.id === id);
      if (current === undefined) {
        return reply.code(400).send(fail('unknown_filament', 'Spoolman lists no such filament'));
      }
      if (!current.correctable || current.historyDensity === null || current.density === null) {
        return reply
          .code(409)
          .send(fail('density_not_correctable', 'The history offers no correction for it'));
      }
      if (current.historyDensity !== request.body.density) {
        return reply
          .code(409)
          .send(
            fail(
              'density_changed',
              `The used-up spools now give ${current.historyDensity}, not ${request.body.density}`,
            ),
          );
      }
      try {
        await deps.spoolman.setFilamentDensity(id, current.historyDensity);
      } catch {
        return reply
          .code(503)
          .send(fail('spoolman_unreachable', 'Spoolman did not take the density'));
      }
      await deps.corrections.record({
        filamentId: id,
        fromDensity: current.density,
        toDensity: current.historyDensity,
        at: deps.clock.now(),
        by: request.principal?.username ?? '',
      });
      const after = await rows();
      return (
        after.rows.find((entry) => entry.id === id) ?? {
          ...current,
          density: current.historyDensity,
          correctable: false,
        }
      );
    },
  );
}
