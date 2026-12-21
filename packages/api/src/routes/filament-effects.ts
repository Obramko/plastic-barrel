import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  BUILTIN_EFFECTS,
  type BuiltinEffect,
  type FilamentEffect,
  markReader,
  PRESET_COLOURS,
  type QueuePreset,
  type SpoolmanDirectory,
} from '@plastic-barrel/core';
import { CatalogRuleError, EffectInUseError, type EffectRepository } from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { DisplayName, ErrorBody, IdParams } from '../schemas.ts';
import { type CatalogSubject, sendCatalogRuleError } from './catalog-rules.ts';

const subject: CatalogSubject = {
  notFound: 'filament_effect_not_found',
  inUse: 'filament_effect_in_use',
};

const Builtin = Type.Union(
  [Type.Unsafe<BuiltinEffect>({ type: 'string', enum: Object.keys(BUILTIN_EFFECTS) }), Type.Null()],
  {
    description: 'Which of the effects every farm starts with it is; null for one a person added.',
  },
);
const EffectNameSchema = Type.Union([Type.String(), Type.Null()], {
  description:
    'The name a person gave; null for a built-in effect under its built-in name, which a client shows in the reader’s language.',
});

export const EffectRefSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  builtin: Builtin,
  name: EffectNameSchema,
});

/** What people said about a filament's effect. */
export const FilamentMarkSchema = Type.Object({
  effect: Type.Union([EffectRefSchema, Type.Null()], {
    description: 'What the filament has besides its colour, such as matte; null for none.',
  }),
  ordinary: Type.Boolean({
    description:
      'Whether a person called the filament ordinary. False with a null `effect` is a filament nobody marked; colour rules read both as ordinary.',
  }),
});

export const EffectSchema = Type.Object({
  ...EffectRefSchema.properties,
  otherNames: Type.Array(Type.String(), {
    description: 'Other words that mean this effect; suggestions look for them in filament names.',
  }),
  filamentIds: Type.Array(Type.String(), { description: 'Its Spoolman filaments.' }),
});

const EffectInUseBody = Type.Object({
  error: Type.String(),
  code: Type.Literal('filament_effect_in_use'),
  usage: Type.Object(
    {
      order: Type.Union([
        Type.Object({ id: Type.String({ format: 'uuid' }), name: Type.String() }),
        Type.Null(),
      ]),
      queue: Type.Union([
        Type.Object({
          id: Type.String({ format: 'uuid' }),
          name: Type.Union([Type.String(), Type.Null()]),
          preset: Type.Union([
            Type.Unsafe<QueuePreset>({ type: 'string', enum: Object.keys(PRESET_COLOURS) }),
            Type.Null(),
          ]),
        }),
        Type.Null(),
      ]),
    },
    {
      description:
        'Where a colour rule names the effect: the first order, or the queue of a row outside orders.',
    },
  ),
});

const OtherNames = Type.Array(Type.String({ maxLength: 100 }), {
  maxItems: 50,
  description:
    'Other words that mean this effect. A word another effect has as its name or other name answers 409 `name_taken`.',
});

export function effectOut(effect: FilamentEffect) {
  return {
    id: effect.id,
    builtin: effect.builtin,
    name: effect.name,
    otherNames: effect.otherNames,
    filamentIds: effect.filamentIds,
  };
}

/**
 * The farm's effects and the effect of each filament (filament effects spec). Everyone signed in
 * reads them; `catalog.manage` changes the list and `filaments.map` gives a filament its effect.
 */
export function filamentEffectRoutes(
  app: FastifyInstance,
  deps: { effects: EffectRepository; spoolman: Pick<SpoolmanDirectory, 'filaments'> },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['filaments'];
  const manage = { permission: 'catalog.manage' } as const;

  async function handle<T>(reply: FastifyReply, work: () => Promise<T>) {
    try {
      return await work();
    } catch (error) {
      if (error instanceof CatalogRuleError) return sendCatalogRuleError(reply, error, subject);
      throw error;
    }
  }

  api.get(
    '/api/filament-effects',
    {
      config: { permission: 'authenticated', kiosk: true },
      schema: {
        tags,
        description: 'Every effect of the farm by name, with its Spoolman filaments.',
        response: { 200: Type.Array(EffectSchema) },
      },
    },
    async () => (await deps.effects.list()).map(effectOut),
  );

  api.post(
    '/api/filament-effects',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Adds an effect. A word belongs to one effect, as its name or another name, without regard to case, and none is called Ordinary (409 `name_taken`).',
        body: Type.Object({ name: DisplayName, otherNames: Type.Optional(OtherNames) }),
        response: { 201: EffectSchema, 409: ErrorBody },
      },
    },
    async (request, reply) =>
      handle(reply, async () =>
        reply.code(201).send(effectOut(await deps.effects.create(request.body))),
      ),
  );

  api.patch(
    '/api/filament-effects/:id',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Renames an effect or changes its other names; fields left out stay. A null `name` gives a built-in effect its built-in name back.',
        params: IdParams,
        body: Type.Object({
          name: Type.Optional(Type.Union([DisplayName, Type.Null()])),
          otherNames: Type.Optional(OtherNames),
        }),
        response: { 200: EffectSchema, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) =>
      handle(reply, async () =>
        effectOut(await deps.effects.change(request.params.id, request.body)),
      ),
  );

  api.delete(
    '/api/filament-effects/:id',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Deletes an effect; its filaments are then not marked. One that a colour rule of an order or a queue row names answers 409 `filament_effect_in_use` with `usage`: the order, or the queue.',
        params: IdParams,
        response: { 204: Type.Null(), 404: ErrorBody, 409: EffectInUseBody },
      },
    },
    async (request, reply) =>
      handle(reply, async () => {
        try {
          await deps.effects.delete(request.params.id);
        } catch (error) {
          if (!(error instanceof EffectInUseError)) throw error;
          return reply
            .code(409)
            .send({ error: error.message, code: 'filament_effect_in_use', usage: error.usage });
        }
        return reply.code(204).send(null);
      }),
  );

  api.put(
    '/api/filaments/:filamentId/effect',
    {
      config: { permission: 'filaments.map' },
      schema: {
        tags,
        description:
          'Gives a Spoolman filament this effect in place of any other; null is a person’s word that the filament is ordinary. A filament Spoolman does not list answers 400 `unknown_filament`, and 503 `spoolman_unreachable` when the farm has no list of filaments. A filament marked earlier can be called ordinary either way.',
        params: Type.Object({
          filamentId: Type.String({ pattern: '^[1-9][0-9]{0,15}$' }),
        }),
        body: Type.Object({
          effectId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
        }),
        response: { 200: FilamentMarkSchema, 400: ErrorBody, 404: ErrorBody, 503: ErrorBody },
      },
    },
    async (request, reply) => {
      const { filamentId } = request.params;
      const { effectId } = request.body;
      const filaments = await deps.spoolman.filaments();
      const marked = (await deps.effects.marks()).has(filamentId);
      if (filaments === null && (effectId !== null || !marked)) {
        return reply
          .code(503)
          .send(fail('spoolman_unreachable', 'The farm has no list of Spoolman filaments'));
      }
      return handle(reply, async () => {
        await deps.effects.mark(
          filamentId,
          effectId,
          new Map((filaments ?? []).map((filament) => [filament.id, filament])),
        );
        return markReader(await deps.effects.list(), await deps.effects.marks())(filamentId);
      });
    },
  );
}
