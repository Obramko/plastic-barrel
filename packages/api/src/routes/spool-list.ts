import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { type FarmRuntime, listSpools, type SpoolmanDirectory } from '@plastic-barrel/core';
import type {
  ColourRepository,
  EffectRepository,
  OrderRepository,
  PlateRepository,
  PrintRunRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { ErrorBody, SpoolmanWeightFields } from '../schemas.ts';
import { pausedSlot, spoolRows } from '../spool-rows.ts';
import type { ServerSpoolmanDirectory } from '../spoolman-directory.ts';
import { SpoolmanFilamentSchema } from './colours.ts';

export const SpoolRowSchema = Type.Object({
  id: Type.String({ description: "The spool's number in the farm's Spoolman." }),
  filament: Type.Object({
    ...SpoolmanFilamentSchema.properties,
    namedColour: Type.Union([Type.String(), Type.Null()], {
      description: 'The name of its named colour; null for none.',
    }),
  }),
  remainingG: Type.Union([Type.Number(), Type.Null()], {
    description: 'Grams left, corrected for the printers the spool was on; null when unknown.',
  }),
  ...SpoolmanWeightFields,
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

const SpoolmanStatusSchema = Type.Union([
  Type.Literal('available'),
  Type.Literal('unavailable'),
  Type.Literal('unconfigured'),
  Type.Literal('rejected'),
]);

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
  deps: {
    farm: FarmRuntime;
    colours: ColourRepository;
    effects: Pick<EffectRepository, 'list' | 'marks'>;
    spoolman: SpoolmanDirectory & Pick<ServerSpoolmanDirectory, 'refresh'>;
    runs: Pick<PrintRunRepository, 'get'>;
    plates: Pick<PlateRepository, 'version'>;
    orders: Pick<OrderRepository, 'shelf'>;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  api.get(
    '/api/spools',
    {
      config: { permission: 'authenticated', kiosk: true },
      schema: {
        tags: ['filaments'],
        description:
          "The farm's spools that are not archived, for the spool picker. With `profileId`, spools of filaments linked to that filament profile come first and the others say `not_linked` or `other_material`; `material` starts as the profile's own when it is left out, and an empty `material` means every material. `search` matches the spool number, the filament name, the named colour and the effect in every language; `colour` is a named colour's name; `state` is `all`, `new` or `started`. Started spools come first, the ones with less left first; with `firstOf` (a filament id, for \"Spool replaced\") unused spools of that filament come before everything. Each group returns at most `limit` spools (20) and its full count. Answers 200 while Spoolman is down, with the last list. With `runId`, a print run that is paused, the list is for the slot the spool goes to: the one the filament change it waits at leads to, else the one printing now; that slot's filament profile stands in for a `profileId` left out, and `run` says which slot it is. `compatibleOnly` keeps the spools of filaments linked to the profile (a profile without links keeps every spool); `orderColoursOnly` keeps those the colour rules of the run's orders take for the parts that slot prints. Both narrow nothing while the run is not paused, and `run` is then null. 404 `not_found` for an unknown run.",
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
          runId: Type.Optional(Type.String({ format: 'uuid' })),
          compatibleOnly: Type.Optional(Type.Boolean()),
          orderColoursOnly: Type.Optional(Type.Boolean()),
        }),
        response: {
          200: Type.Object({
            spoolman: SpoolmanStatusSchema,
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
            run: Type.Union(
              [
                Type.Object({
                  slot: Type.Integer(),
                  profileId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()], {
                    description: "The slot's filament profile; null when the version has none.",
                  }),
                  colourRules: Type.Boolean({
                    description:
                      'Whether a colour rule of its orders names a part the slot prints.',
                  }),
                }),
                Type.Null(),
              ],
              { description: 'The paused run `runId` names, for its slot; null without one.' },
            ),
          }),
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const query = request.query;
      const run = query.runId === undefined ? null : await deps.runs.get(query.runId);
      if (query.runId !== undefined && run === null) {
        return reply.code(404).send(fail('not_found', 'No such print run'));
      }
      const paused = run === null ? null : await pausedSlot(deps, run);
      const profileId = query.profileId ?? paused?.profileId ?? undefined;
      const profile = profileId === undefined ? null : await deps.colours.getProfile(profileId);
      if (query.profileId !== undefined && profile === null) {
        return reply.code(404).send(fail('filament_profile_not_found', 'No such filament profile'));
      }
      const rows = await spoolRows(deps, profile);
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
          compatibleOnly: paused !== null && query.compatibleOnly === true,
          filamentFits: query.orderColoursOnly === true ? (paused?.colours ?? null) : null,
        }),
        run:
          paused === null
            ? null
            : {
                slot: paused.slot,
                profileId: paused.profileId,
                colourRules: paused.colours !== null,
              },
      };
    },
  );

  api.post(
    '/api/spoolman/refresh',
    {
      config: { permission: 'authenticated', kiosk: true },
      schema: {
        tags: ['filaments'],
        description:
          "Reads the filaments and the spools from the farm's Spoolman now instead of waiting for the cached lists to age out (a minute), so a spool just added in Spoolman shows on the next read of `GET /api/spools` and `GET /api/spoolman/filaments`. Answers with how Spoolman answered; while it is down the last lists stay and the status is `unavailable`.",
        response: { 200: Type.Object({ spoolman: SpoolmanStatusSchema }) },
      },
    },
    async () => {
      await deps.spoolman.refresh();
      return { spoolman: deps.spoolman.status() };
    },
  );
}
