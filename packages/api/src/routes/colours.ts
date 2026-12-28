import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  type ColourRule,
  compatibility,
  effectiveSettings,
  type FilamentProfile,
  filterFilaments,
  markReader,
  materialAccepted,
  parseHex,
  resolveRule,
  type SpoolmanDirectory,
  stockWeightOf,
} from '@plastic-barrel/core';
import {
  CatalogRuleError,
  type ColourRepository,
  type EffectRepository,
  FilamentProfileInUseError,
  NamedByRuleError,
  type PlateRepository,
  type SettingsRepository,
  type StoredColour,
} from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { linkSuggestions } from '../link-suggestions.ts';
import {
  DisplayName,
  ErrorBody,
  IdParams,
  LinkSuggestionSchema,
  RuleEffects,
  SpoolmanWeightFields,
} from '../schemas.ts';
import type { SettingsService } from '../settings.ts';
import {
  type CatalogSubject,
  Deleted,
  IncludeDeleted,
  namedByRuleBody,
  sendCatalogRuleError,
} from './catalog-rules.ts';
import { FilamentMarkSchema } from './filament-effects.ts';

const namedSubject: CatalogSubject = {
  notFound: 'named_colour_not_found',
  inUse: 'named_colour_in_use',
};
const profileSubject: CatalogSubject = {
  notFound: 'filament_profile_not_found',
  inUse: 'filament_profile_in_use',
};

const Hex = Type.Union(
  [Type.String({ pattern: '^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$' }), Type.Null()],
  { description: 'A colour to show it with, as `#rrggbb` or `#rgb`; null for none.' },
);
export const FilamentId = Type.String({
  pattern: '^[1-9][0-9]{0,15}$',
  description: "A filament's id in the farm's Spoolman.",
});

/** Filaments to link to one filament profile, as the confirmation and the start by hand take them. */
export const ProfileLinks = Type.Object({
  filamentProfileId: Type.String({ format: 'uuid' }),
  filamentIds: Type.Array(FilamentId, { minItems: 1, maxItems: 500 }),
});
const Material = Type.String({ minLength: 1, maxLength: 60 });
export const SpoolmanStatusSchema = Type.Union(
  [
    Type.Literal('available'),
    Type.Literal('unavailable'),
    Type.Literal('unconfigured'),
    Type.Literal('rejected'),
  ],
  {
    description:
      '`unconfigured` while the farm has no Spoolman; `unavailable` when it did not answer, and the last list it gave is used.',
  },
);

export const NamedColourSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.String(),
  hex: Type.Union([Type.String(), Type.Null()]),
  otherNames: Type.Array(Type.String(), {
    description:
      'Other words that mean exactly this colour, such as translations. Colour suggestions look for them in filament names.',
  }),
  filamentIds: Type.Array(Type.String(), { description: 'Its Spoolman filaments.' }),
  deleted: Deleted,
});

export const FilamentProfileSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.String({ description: 'The preset name as the gcode gives it.' }),
  printerProfileId: Type.String({ format: 'uuid' }),
  material: Type.String(),
  filamentIds: Type.Array(Type.String(), {
    description: 'The Spoolman filaments linked to it; none means nothing is known.',
  }),
});

export const SpoolmanFilamentSchema = Type.Object({
  id: Type.String(),
  name: Type.String(),
  vendor: Type.Union([Type.String(), Type.Null()]),
  material: Type.String(),
  colourHex: Type.Union([Type.String(), Type.Null()], {
    description: '`#rrggbb`; null for none and for a filament of several colours.',
  }),
  multiColourHexes: Type.Union([Type.Array(Type.String()), Type.Null()], {
    description: 'The colours of a filament of several colours, in order; null for one colour.',
  }),
  multiColourKind: Type.Union(
    [Type.Literal('coaxial'), Type.Literal('longitudinal'), Type.Null()],
    { description: 'How the colours run: side by side (`coaxial`) or one after another.' },
  ),
  namedColour: Type.Union([
    Type.Object({ id: Type.String({ format: 'uuid' }), name: Type.String() }),
    Type.Null(),
  ]),
  ...FilamentMarkSchema.properties,
});

export function namedOut(colour: StoredColour) {
  return {
    id: colour.id,
    name: colour.name,
    hex: colour.hex,
    otherNames: colour.otherNames,
    filamentIds: colour.filamentIds,
    deleted: colour.deleted,
  };
}

/** Other names as a request gives them; the repository trims them and drops repeats. */
const OtherNames = Type.Array(Type.String({ maxLength: 100 }), {
  maxItems: 50,
  description:
    'Other words that mean exactly this colour. A word another colour has as its name or other name answers 409 `name_taken`.',
});

/** The 409 of a filament profile that plate versions use: the error body and where it is used. */
const ProfileInUseBody = Type.Object({
  error: Type.String(),
  code: Type.Literal('filament_profile_in_use'),
  usage: Type.Object({
    plateVersions: Type.Integer({ description: 'How many plate versions have a slot of it.' }),
    plates: Type.Array(Type.Object({ id: Type.String({ format: 'uuid' }), name: Type.String() }), {
      description: 'The plates those versions belong to, by name.',
    }),
  }),
});

function profileOut(profile: FilamentProfile) {
  return {
    id: profile.id,
    name: profile.name,
    printerProfileId: profile.printerProfileId,
    material: profile.material,
    filamentIds: profile.filamentIds,
  };
}

/** A hex value as stored: `#rrggbb` in lower case, or null. */
function storedHex(hex: string | null): string | null {
  return hex === null ? null : parseHex(hex);
}

/**
 * Named colours, filament profiles and the farm's Spoolman filaments (M2a spec 2.4 and section 6).
 * Everyone signed in reads them; `catalog.manage` creates and changes named colours and profiles,
 * and `filaments.map` links and unlinks filaments.
 */
export function colourRoutes(
  app: FastifyInstance,
  deps: {
    colours: ColourRepository;
    plates: Pick<PlateRepository, 'usingProfiles'>;
    effects: Pick<EffectRepository, 'list' | 'marks'>;
    spoolman: SpoolmanDirectory;
    settings: SettingsService;
    settingsRepository: SettingsRepository;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['filaments'];
  const read = { permission: 'authenticated' } as const;
  const manage = { permission: 'catalog.manage' } as const;
  const map = { permission: 'filaments.map' } as const;

  async function handle<T>(reply: FastifyReply, subject: CatalogSubject, work: () => Promise<T>) {
    try {
      return await work();
    } catch (error) {
      if (error instanceof CatalogRuleError) return sendCatalogRuleError(reply, error, subject);
      throw error;
    }
  }

  api.get(
    '/api/named-colours',
    {
      config: { ...read, kiosk: true },
      schema: {
        tags,
        description: 'Every named colour by name, with its Spoolman filaments.',
        querystring: IncludeDeleted,
        response: { 200: Type.Array(NamedColourSchema) },
      },
    },
    async (request) =>
      (await deps.colours.listNamed({ deleted: request.query.includeDeleted === true })).map(
        namedOut,
      ),
  );

  api.post(
    '/api/named-colours',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Adds a named colour. Names are unique without regard to case (409 `name_taken`). The name of a deleted colour brings that colour back under its id, without its filaments.',
        body: Type.Object({ name: DisplayName, hex: Hex, otherNames: Type.Optional(OtherNames) }),
        response: { 201: NamedColourSchema, 409: ErrorBody },
      },
    },
    async (request, reply) =>
      handle(reply, namedSubject, async () => {
        const created = await deps.colours.createNamed({
          name: request.body.name,
          hex: storedHex(request.body.hex),
          ...(request.body.otherNames === undefined ? {} : { otherNames: request.body.otherNames }),
        });
        return reply.code(201).send(namedOut(created));
      }),
  );

  api.patch(
    '/api/named-colours/:id',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Renames a named colour or changes its display colour or other names; fields left out stay.',
        params: IdParams,
        body: Type.Object({
          name: Type.Optional(DisplayName),
          hex: Type.Optional(Hex),
          otherNames: Type.Optional(OtherNames),
        }),
        response: { 200: NamedColourSchema, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) =>
      handle(reply, namedSubject, async () =>
        namedOut(
          await deps.colours.renameNamed(request.params.id, {
            ...(request.body.name === undefined ? {} : { name: request.body.name }),
            ...(request.body.hex === undefined ? {} : { hex: storedHex(request.body.hex) }),
            ...(request.body.otherNames === undefined
              ? {}
              : { otherNames: request.body.otherNames }),
          }),
        ),
      ),
  );

  api.delete(
    '/api/named-colours/:id',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Deletes a named colour and its filament links. Finished and cancelled orders that name it keep its name. One that a colour rule of an active or paused order or of a queue row with parts to make names answers 409 `named_colour_in_use` with `usage`: the order, or the queue.',
        params: IdParams,
        response: {
          204: Type.Null(),
          404: ErrorBody,
          409: namedByRuleBody('named_colour_in_use'),
        },
      },
    },
    async (request, reply) =>
      handle(reply, namedSubject, async () => {
        try {
          await deps.colours.deleteNamed(request.params.id);
        } catch (error) {
          if (!(error instanceof NamedByRuleError)) throw error;
          return reply
            .code(409)
            .send({ error: error.message, code: 'named_colour_in_use', usage: error.usage });
        }
        return reply.code(204).send(null);
      }),
  );

  const LinkParams = Type.Object({ id: Type.String({ format: 'uuid' }), filamentId: FilamentId });

  api.put(
    '/api/named-colours/:id/filaments/:filamentId',
    {
      config: map,
      schema: {
        tags,
        description:
          'Gives a Spoolman filament this named colour, taking it from any other. A filament of several colours joins only filaments of the same combination and kind (409 `mixed_combination`); a filament Spoolman does not list answers 400 `unknown_filament`, and 503 `spoolman_unreachable` when the farm has no list of filaments.',
        params: LinkParams,
        response: {
          200: NamedColourSchema,
          400: ErrorBody,
          404: ErrorBody,
          409: ErrorBody,
          503: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const filaments = await deps.spoolman.filaments();
      if (filaments === null) {
        return reply
          .code(503)
          .send(fail('spoolman_unreachable', 'The farm has no list of Spoolman filaments'));
      }
      return handle(reply, namedSubject, async () =>
        namedOut(
          await deps.colours.linkFilament(
            request.params.filamentId,
            request.params.id,
            new Map(filaments.map((filament) => [filament.id, filament])),
          ),
        ),
      );
    },
  );

  api.delete(
    '/api/named-colours/:id/filaments/:filamentId',
    {
      config: map,
      schema: {
        tags,
        description: 'Takes the filament out of the named colour.',
        params: LinkParams,
        response: { 200: NamedColourSchema, 404: ErrorBody },
      },
    },
    async (request, reply) =>
      handle(reply, namedSubject, async () =>
        namedOut(await deps.colours.unlinkFilament(request.params.filamentId, request.params.id)),
      ),
  );

  api.get(
    '/api/filament-profiles',
    {
      config: { ...read, kiosk: true },
      schema: {
        tags,
        description:
          'Filament profiles by name, narrowed to a printer profile, a material (without regard to case) and part of the name.',
        querystring: Type.Object({
          printerProfileId: Type.Optional(Type.String({ format: 'uuid' })),
          material: Type.Optional(Type.String({ maxLength: 60 })),
          search: Type.Optional(Type.String({ maxLength: 100 })),
        }),
        response: { 200: Type.Array(FilamentProfileSchema) },
      },
    },
    async (request) => {
      const { printerProfileId, material, search } = request.query;
      const profiles = await deps.colours.listProfiles({
        ...(printerProfileId === undefined ? {} : { printerProfileId }),
        ...(material === undefined || material === '' ? {} : { material }),
        ...(search === undefined ? {} : { search }),
      });
      return profiles.map(profileOut);
    },
  );

  api.get(
    '/api/filament-profiles/link-suggestions',
    {
      config: read,
      schema: {
        tags,
        description:
          'The links the farm proposes for filament profiles that have none: those of the profile with the closest name for the same printer profile and material. Nothing is linked until a person links it (`POST /api/filament-profiles/{id}/filaments`). A profile without a close one is left out.',
        response: {
          200: Type.Array(
            Type.Object({
              filamentProfileId: Type.String({ format: 'uuid' }),
              ...LinkSuggestionSchema.properties,
            }),
          ),
        },
      },
    },
    async () =>
      [...(await linkSuggestions(deps))].map(([filamentProfileId, suggestion]) => ({
        filamentProfileId,
        ...suggestion,
      })),
  );

  api.get(
    '/api/filament-profiles/unlinked',
    {
      config: read,
      schema: {
        tags,
        description:
          'The filament profiles without links that plates in use print with, by name: a start of such a plate waits for a person until filaments are linked. A plate counts by the version new work prints; archived and service plates do not count, and a profile no plate needs is left out.',
        response: {
          200: Type.Array(
            Type.Object({
              id: Type.String({ format: 'uuid' }),
              name: Type.String(),
              plates: Type.Integer({ minimum: 1, description: 'How many plates print with it.' }),
            }),
          ),
        },
      },
    },
    async () => {
      const profiles = (await deps.colours.listProfiles()).filter(
        (profile) => profile.filamentIds.length === 0,
      );
      const using = await deps.plates.usingProfiles(profiles.map((profile) => profile.id));
      return profiles.flatMap(({ id, name }) => {
        const plates = using.get(id);
        return plates === undefined ? [] : [{ id, name, plates }];
      });
    },
  );

  api.post(
    '/api/filament-profiles',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Adds a filament profile for a printer profile (201), or answers the one with the same name for that printer profile (200). That one with another material answers 409 `material_mismatch`; an unknown printer profile 400 `unknown_profile`.',
        body: Type.Object({
          name: Type.String({ minLength: 1, maxLength: 200 }),
          printerProfileId: Type.String({ format: 'uuid' }),
          material: Material,
        }),
        response: {
          200: FilamentProfileSchema,
          201: FilamentProfileSchema,
          400: ErrorBody,
          409: ErrorBody,
        },
      },
    },
    async (request, reply) =>
      handle(reply, profileSubject, async () => {
        const before = await deps.colours.listProfiles({
          printerProfileId: request.body.printerProfileId,
        });
        const profile = await deps.colours.createProfile(request.body);
        const existed = before.some((candidate) => candidate.id === profile.id);
        return reply.code(existed ? 200 : 201).send(profileOut(profile));
      }),
  );

  api.delete(
    '/api/filament-profiles/:id',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Deletes a filament profile and its filament links. One that plate versions use answers 409 `filament_profile_in_use` with `usage`: the number of plate versions and the plates they belong to.',
        params: IdParams,
        response: { 204: Type.Null(), 404: ErrorBody, 409: ProfileInUseBody },
      },
    },
    async (request, reply) => {
      try {
        await deps.colours.deleteProfile(request.params.id);
      } catch (error) {
        if (error instanceof FilamentProfileInUseError) {
          return reply.code(409).send({
            error: error.message,
            code: 'filament_profile_in_use',
            usage: error.usage,
          });
        }
        if (error instanceof CatalogRuleError) {
          return sendCatalogRuleError(reply, error, profileSubject);
        }
        throw error;
      }
      return reply.code(204).send(null);
    },
  );

  api.post(
    '/api/filament-profiles/:id/filaments',
    {
      config: map,
      schema: {
        tags,
        description:
          'Links one or several Spoolman filaments to the profile; ones already linked stay.',
        params: IdParams,
        body: Type.Object({ filamentIds: Type.Array(FilamentId, { minItems: 1, maxItems: 500 }) }),
        response: { 200: FilamentProfileSchema, 404: ErrorBody },
      },
    },
    async (request, reply) =>
      handle(reply, profileSubject, async () =>
        profileOut(await deps.colours.linkProfile(request.params.id, request.body.filamentIds)),
      ),
  );

  api.delete(
    '/api/filament-profiles/:id/filaments/:filamentId',
    {
      config: map,
      schema: {
        tags,
        description: 'Unlinks a filament from the profile.',
        params: LinkParams,
        response: { 200: FilamentProfileSchema, 404: ErrorBody },
      },
    },
    async (request, reply) =>
      handle(reply, profileSubject, async () =>
        profileOut(await deps.colours.unlinkProfile(request.params.id, request.params.filamentId)),
      ),
  );

  api.get(
    '/api/filament-profiles/:id/compatibility',
    {
      config: read,
      schema: {
        tags,
        description:
          'Whether a filament is linked to the profile, not linked, or `unknown` because the profile has no links at all.',
        params: IdParams,
        querystring: Type.Object({ filamentId: FilamentId }),
        response: {
          200: Type.Object({
            compatibility: Type.Union([
              Type.Literal('linked'),
              Type.Literal('not_linked'),
              Type.Literal('unknown'),
            ]),
          }),
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const profile = await deps.colours.getProfile(request.params.id);
      if (profile === null) {
        return reply.code(404).send(fail('filament_profile_not_found', 'No such filament profile'));
      }
      return { compatibility: compatibility(profile.filamentIds, request.query.filamentId) };
    },
  );

  api.get(
    '/api/spoolman/filaments',
    {
      config: { ...read, kiosk: true },
      schema: {
        tags,
        description:
          "The farm's Spoolman filaments, each with its named colour and effect, narrowed on the server: `search` matches the name, the maker, the material, the named colour and the effect in every language; `material` and `maker` without regard to case; `colour` is a named colour's id or `none`; `notLinkedTo` leaves out filaments already linked to that filament profile. `total` counts every filament before narrowing. Answers 200 while Spoolman is down, with the last list.",
        querystring: Type.Object({
          search: Type.Optional(Type.String({ maxLength: 100 })),
          material: Type.Optional(Type.String({ maxLength: 60 })),
          maker: Type.Optional(Type.String({ maxLength: 100 })),
          colour: Type.Optional(Type.String({ maxLength: 40 })),
          notLinkedTo: Type.Optional(Type.String({ format: 'uuid' })),
        }),
        response: {
          200: Type.Object({
            spoolman: SpoolmanStatusSchema,
            total: Type.Integer(),
            filaments: Type.Array(SpoolmanFilamentSchema),
          }),
        },
      },
    },
    async (request) => {
      const filaments = (await deps.spoolman.filaments()) ?? [];
      const names = new Map((await deps.colours.listNamed()).map((c) => [c.id, c.name]));
      const owner = new Map<string, { id: string; name: string }>();
      for (const [colourId, ids] of await deps.colours.namedFilaments()) {
        for (const id of ids) owner.set(id, { id: colourId, name: names.get(colourId) ?? '' });
      }
      const markOf = markReader(await deps.effects.list(), await deps.effects.marks());
      const { notLinkedTo, ...query } = request.query;
      const linked =
        notLinkedTo === undefined
          ? undefined
          : new Set((await deps.colours.getProfile(notLinkedTo))?.filamentIds ?? []);
      return {
        spoolman: deps.spoolman.status(),
        total: filaments.length,
        filaments: filterFilaments(filaments, (id) => owner.get(id) ?? null, markOf, {
          ...query,
          ...(linked === undefined ? {} : { exclude: linked }),
        }),
      };
    },
  );

  const ColourMode = Type.Union(
    [Type.Literal('any'), Type.Literal('named'), Type.Literal('hex'), Type.Literal('filament')],
    {
      description:
        '`any` takes every filament of the materials, `named` those of the named colours in `values`, `hex` those within the colour distance of the `#rrggbb` values, `filament` the Spoolman filament ids in `values`.',
    },
  );

  api.post(
    '/api/colour-rules/preview',
    {
      // The order form previews its colour rules too.
      config: { permission: ['catalog.view', 'orders.manage'] },
      schema: {
        tags,
        description:
          'What a colour rule accepts before it is saved (M2a spec 2.6): per value, the farm\'s Spoolman filaments it takes and their spools on hand. `materials` is required: a list of one or more, or null for "Any material" (400 `materials_required` when it is missing or empty); the `filament` mode ignores it. `effects` keeps only filaments of these effects; left out, any. `deltaE` overrides the farm\'s `colourMatchDeltaE`. An `any` rule lists every filament of its materials as one group with a null value. A filament a named colour holds that Spoolman no longer lists stays, with `inSpoolman` false. Answers 200 while Spoolman is down or missing; `hex` then finds nothing.',
        body: Type.Object({
          materials: Type.Optional(
            Type.Union([Type.Array(Material, { maxItems: 20 }), Type.Null()]),
          ),
          mode: ColourMode,
          values: Type.Array(Type.String({ minLength: 1, maxLength: 60 }), { maxItems: 100 }),
          effects: Type.Optional(RuleEffects),
          deltaE: Type.Optional(Type.Number({ minimum: 0.5, maximum: 30 })),
          orderId: Type.Optional(Type.String({ format: 'uuid' })),
        }),
        response: {
          200: Type.Object({
            spoolman: SpoolmanStatusSchema,
            groups: Type.Array(
              Type.Object({
                value: Type.Union([Type.String(), Type.Null()]),
                filaments: Type.Array(
                  Type.Object({
                    id: Type.String(),
                    name: Type.String(),
                    colourHex: Type.Union([Type.String(), Type.Null()]),
                    inSpoolman: Type.Boolean(),
                    spools: Type.Array(
                      Type.Object({
                        id: Type.String(),
                        remainingG: Type.Union([Type.Number(), Type.Null()]),
                        ...SpoolmanWeightFields,
                      }),
                    ),
                  }),
                ),
              }),
            ),
          }),
          400: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const body = request.body;
      if (
        body.mode !== 'filament' &&
        (body.materials === undefined || body.materials?.length === 0)
      ) {
        return reply
          .code(400)
          .send(
            fail(
              'materials_required',
              'A colour rule needs its materials: one or more, or null for any material',
            ),
          );
      }
      const materials = body.mode === 'filament' ? null : (body.materials ?? null);
      const values =
        body.mode === 'hex' ? body.values.map((value) => parseHex(value) ?? value) : body.values;
      const effects = body.effects ?? null;
      const rule: ColourRule = { roleId: '', materials, mode: body.mode, values, effects };
      const filaments = await deps.spoolman.filaments();
      const spools = (await deps.spoolman.spools()) ?? [];
      const own =
        body.orderId === undefined
          ? undefined
          : (
              (await deps.settingsRepository.overrides('order', body.orderId)) as {
                colourMatchDeltaE?: number;
              }
            ).colourMatchDeltaE;
      const deltaE =
        body.deltaE ?? own ?? effectiveSettings(await deps.settings.farm(), {}).colourMatchDeltaE;
      const world = {
        namedFilaments: await deps.colours.namedFilaments(),
        filaments,
        deltaE,
        effects: await deps.effects.marks(),
      };
      const byId = new Map((filaments ?? []).map((filament) => [filament.id, filament]));
      const groups = resolveRule(rule, world) ?? [
        (filaments ?? [])
          .filter((filament) => materialAccepted(materials, filament.material))
          .map((filament) => filament.id),
      ];
      const describe = (id: string) => {
        const filament = byId.get(id);
        return {
          id,
          name: filament?.name ?? '',
          colourHex: filament?.colourHex ?? null,
          inSpoolman: filament !== undefined,
          spools: spools
            .filter((spool) => spool.filamentId === id)
            .map((spool) => {
              const { remainingG, spoolmanG, correction } = stockWeightOf(spool);
              return { id: spool.id, remainingG, spoolmanG, correction };
            }),
        };
      };
      return {
        spoolman: deps.spoolman.status(),
        groups: groups.map((ids, index) => ({
          value: body.mode === 'any' ? null : (values[index] ?? null),
          filaments: ids.map(describe),
        })),
      };
    },
  );
}
