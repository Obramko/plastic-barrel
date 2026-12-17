import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  compatibility,
  type FarmRuntime,
  listSpools,
  materialKey,
  type SpoolLink,
  type SpoolmanDirectory,
  type SpoolRow,
} from '@plastic-barrel/core';
import type { ColourRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { ErrorBody } from '../schemas.ts';
import { SpoolmanFilamentSchema } from './colours.ts';

const SpoolRowSchema = Type.Object({
  id: Type.String({ description: "The spool's number in the farm's Spoolman." }),
  filament: Type.Object({
    ...SpoolmanFilamentSchema.properties,
    namedColour: Type.Union([Type.String(), Type.Null()], {
      description: 'The name of its named colour; null for none.',
    }),
  }),
  remainingG: Type.Union([Type.Number(), Type.Null()]),
  comment: Type.Union([Type.String(), Type.Null()], {
    description: 'The spool’s comment in Spoolman; null for none.',
  }),
  state: Type.Union([Type.Literal('new'), Type.Literal('started')], {
    description: '`new` when nothing was used from it.',
  }),
  link: Type.Union(
    [
      Type.Literal('linked'),
      Type.Literal('not_linked'),
      Type.Literal('other_material'),
      Type.Literal('unknown'),
    ],
    {
      description:
        'How its filament stands to the profile: linked, not linked, of another material, or `unknown` when the profile has no links or none was given.',
    },
  ),
  printer: Type.Union(
    [
      Type.Object({
        id: Type.String({ format: 'uuid' }),
        name: Type.String(),
        printing: Type.Boolean({
          description: 'Whether that printer heats, prints or is paused with it.',
        }),
      }),
      Type.Null(),
    ],
    { description: 'The printer the spool is active on; null for none.' },
  ),
});

const Group = Type.Object({
  count: Type.Integer({ description: 'Every spool of the group, beyond `limit` too.' }),
  spools: Type.Array(SpoolRowSchema),
});

/**
 * The spool picker's list (M2a spec 2.9, plan R34): the farm's spools searched, filtered, sorted,
 * counted and cut into bounded groups on the server.
 */
export function spoolListRoutes(
  app: FastifyInstance,
  deps: { farm: FarmRuntime; colours: ColourRepository; spoolman: SpoolmanDirectory },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  api.get(
    '/api/spools',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags: ['filaments'],
        description:
          "The farm's spools that are not archived, for the spool picker. With `profileId`, spools of filaments linked to that filament profile come first and the others say `not_linked` or `other_material`; `material` starts as the profile's own when it is left out, and an empty `material` means every material. `search` matches the spool number, the filament name and the named colour; `colour` is a named colour's name; `state` is `all`, `new` or `started`. Started spools come first, the ones with less left first; with `firstOf` (a filament id, for \"Spool replaced\") unused spools of that filament come before everything. Each group returns at most `limit` spools (20) and its full count. Answers 200 while Spoolman is down, with the last list.",
        querystring: Type.Object({
          profileId: Type.Optional(Type.String({ format: 'uuid' })),
          search: Type.Optional(Type.String({ maxLength: 100 })),
          material: Type.Optional(Type.String({ maxLength: 60 })),
          maker: Type.Optional(Type.String({ maxLength: 100 })),
          colour: Type.Optional(Type.String({ maxLength: 100 })),
          state: Type.Optional(
            Type.Union([Type.Literal('all'), Type.Literal('new'), Type.Literal('started')]),
          ),
          firstOf: Type.Optional(Type.String({ pattern: '^[1-9][0-9]{0,15}$' })),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
        }),
        response: {
          200: Type.Object({
            spoolman: Type.Union([
              Type.Literal('available'),
              Type.Literal('unavailable'),
              Type.Literal('unconfigured'),
              Type.Literal('rejected'),
            ]),
            total: Type.Integer({ description: 'Every spool, before the query.' }),
            found: Type.Integer({ description: 'The spools the query keeps.' }),
            linked: Group,
            other: Group,
            colours: Type.Array(
              Type.Object({
                name: Type.String(),
                hex: Type.Union([Type.String(), Type.Null()]),
                count: Type.Integer(),
              }),
              { description: 'Quick colour chips, most spools first.' },
            ),
          }),
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const query = request.query;
      const profile =
        query.profileId === undefined ? null : await deps.colours.getProfile(query.profileId);
      if (query.profileId !== undefined && profile === null) {
        return reply.code(404).send(fail('filament_profile_not_found', 'No such filament profile'));
      }
      const spools = (await deps.spoolman.spools()) ?? [];
      const filaments = new Map(
        ((await deps.spoolman.filaments()) ?? []).map((filament) => [filament.id, filament]),
      );
      const names = new Map((await deps.colours.listNamed()).map((c) => [c.id, c.name]));
      const namedOf = new Map<string, string>();
      for (const [colourId, ids] of await deps.colours.namedFilaments()) {
        for (const id of ids) namedOf.set(id, names.get(colourId) ?? '');
      }
      const onPrinter = new Map<string, { id: string; name: string; printing: boolean }>();
      for (const view of deps.farm.views()) {
        if (view.spool?.source !== 'spoolman' || view.spool.id === null) continue;
        const printing = ['heating', 'printing', 'paused'].includes(view.state);
        onPrinter.set(view.spool.id, { id: view.id, name: view.name, printing });
      }
      for (const view of deps.farm.views()) {
        const printing = ['heating', 'printing', 'paused'].includes(view.state);
        for (const spoolId of deps.farm.heldSpools(view.id)) {
          onPrinter.set(spoolId, { id: view.id, name: view.name, printing });
        }
      }
      const linkOf = (filamentId: string, material: string): SpoolLink => {
        if (profile === null) return 'unknown';
        const known = compatibility(profile.filamentIds, filamentId);
        if (known !== 'not_linked') return known;
        return materialKey(material) === materialKey(profile.material)
          ? 'not_linked'
          : 'other_material';
      };
      const rows: SpoolRow[] = spools.flatMap((spool) => {
        const filament = filaments.get(spool.filamentId);
        if (filament === undefined) return [];
        return [
          {
            id: spool.id,
            filament: { ...filament, namedColour: namedOf.get(filament.id) ?? null },
            remainingG: spool.remainingG,
            comment: spool.comment ?? null,
            state: spool.usedG > 0 ? 'started' : 'new',
            link: linkOf(filament.id, filament.material),
            printer: onPrinter.get(spool.id) ?? null,
          },
        ];
      });
      const material =
        query.material === undefined ? (profile?.material ?? null) : query.material || null;
      return {
        spoolman: deps.spoolman.status(),
        ...listSpools(rows, {
          profileId: profile?.id ?? null,
          search: query.search ?? '',
          material,
          maker: query.maker || null,
          colour: query.colour || null,
          state: query.state ?? 'all',
          firstOf: query.firstOf ?? null,
          limit: query.limit ?? 20,
        }),
      };
    },
  );
}
