import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  type BedGeometry,
  CatalogNotFoundError,
  type Clock,
  describeBed,
} from '@plastic-barrel/core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import Type from 'typebox';
import { type CatalogService, CatalogStopError, type ImportStop } from '../catalog.ts';
import { ErrorCodeSchema, fail } from '../errors.ts';
import { BedView, DateTime, ErrorBody, ProfileMode, Technology } from '../schemas.ts';

const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) =>
  Type.Union([schema, Type.Null()]);

const SourceParams = Type.Object({
  source: Type.String({ pattern: '^[a-z0-9-]{1,32}$', description: 'The source, such as `orca`.' }),
});

const Release = Type.Object(
  {
    name: Type.String({ description: 'The source as attribution names it.' }),
    label: Type.String({ description: 'The release, such as `v2.4.2`, or `local folder`.' }),
    commit: Nullable(Type.String()),
    url: Nullable(Type.String({ description: 'Where people can see the data of this release.' })),
    license: Nullable(Type.String()),
  },
  { description: 'What the source reads now; imported rows keep it for attribution.' },
);

const Stop = Type.Object(
  {
    code: ErrorCodeSchema,
    error: Type.String(),
    retryAt: Nullable(DateTime),
    tokenUsed: Type.Boolean({ description: 'Whether the refused requests carried a token.' }),
  },
  { description: 'Why the source stopped answering.' },
);

const ModelKey = Type.String({ minLength: 1, maxLength: 300 });

const Picks = Type.Object({
  models: Type.Array(
    Type.Object({
      key: ModelKey,
      variants: Type.Array(Type.String({ minLength: 1, maxLength: 20 }), { maxItems: 32 }),
    }),
    { minItems: 1, maxItems: 200 },
  ),
});

const Action = Type.Union([
  Type.Literal('create'),
  Type.Literal('update'),
  Type.Literal('unchanged'),
]);
const Failure = Type.Object({
  key: Type.String(),
  variant: Nullable(Type.String()),
  reason: Type.String({ description: 'In English, for people and logs.' }),
});

function bedView(bed: BedGeometry) {
  return { ...bed, ...describeBed(bed.polygon) };
}

/** Status and body for a source that stopped answering. */
function stopAnswer(stop: ImportStop): {
  status: 429 | 502;
  body: { code: ImportStop['code']; error: string; retryAt: Date | null; tokenUsed: boolean };
} {
  return {
    status: stop.code === 'catalog_rate_limited' ? 429 : 502,
    body: {
      code: stop.code,
      error: stop.message,
      retryAt: stop.retryAt,
      tokenUsed: stop.tokenUsed,
    },
  };
}

/**
 * Importing printer models from catalog sources such as Orca Slicer's printer database (spec 4.12,
 * ADR 0012). Everything here needs `printers.manage`: it reaches outside the farm.
 */
export function catalogRoutes(
  app: FastifyInstance,
  deps: { catalog: CatalogService; clock: Clock },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['catalog'];
  const errors = { 404: ErrorBody, 429: Stop, 502: Stop };

  /** Runs a source request; on a refusal it answers and returns null. */
  async function run<T>(
    reply: FastifyReply,
    source: string,
    task: () => Promise<T>,
  ): Promise<{ value: T } | null> {
    if (!deps.catalog.has(source)) {
      await reply.code(404).send(fail('catalog_source_not_found', `No catalog source ${source}`));
      return null;
    }
    try {
      return { value: await task() };
    } catch (error) {
      if (error instanceof CatalogStopError) {
        const { status, body } = stopAnswer(error.stop);
        if (status === 429 && error.stop.retryAt !== null) {
          const waitMs = error.stop.retryAt.getTime() - deps.clock.now().getTime();
          reply.header('retry-after', String(Math.max(0, Math.ceil(waitMs / 1000))));
        }
        await reply.code(status).send(body);
        return null;
      }
      if (error instanceof CatalogNotFoundError) {
        await reply.code(404).send(fail('catalog_entry_not_found', error.message));
        return null;
      }
      throw error;
    }
  }

  api.get(
    '/api/catalog/:source/vendors',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags,
        description:
          'The vendors of the source’s current release, each with its model names for a search.',
        params: SourceParams,
        response: {
          200: Type.Object({
            release: Release,
            vendors: Type.Array(
              Type.Object({
                id: Type.String(),
                name: Type.String(),
                models: Type.Array(Type.String()),
              }),
            ),
          }),
          ...errors,
        },
      },
    },
    async (request, reply) => {
      const result = await run(reply, request.params.source, () =>
        deps.catalog.vendors(request.params.source),
      );
      return result === null ? reply : result.value;
    },
  );

  api.get(
    '/api/catalog/:source/vendors/:vendor/models',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags,
        description: 'A vendor’s models, each with what the farm has already imported of it.',
        params: Type.Object({
          ...SourceParams.properties,
          vendor: Type.String({ minLength: 1, maxLength: 200 }),
        }),
        response: {
          200: Type.Object({
            release: Release,
            models: Type.Array(
              Type.Object({
                key: Type.String(),
                vendor: Type.String(),
                name: Type.String(),
                technology: Technology,
                variants: Type.Array(Type.String()),
                hasImage: Type.Boolean({
                  description: 'Whether `GET /api/catalog/{source}/image?key=` has a picture.',
                }),
                imported: Nullable(
                  Type.Object({
                    modelId: Type.String(),
                    variants: Type.Array(Type.String(), {
                      description: 'Nozzle variants imported as profiles.',
                    }),
                  }),
                ),
              }),
            ),
          }),
          ...errors,
        },
      },
    },
    async (request, reply) => {
      const result = await run(reply, request.params.source, () =>
        deps.catalog.models(request.params.source, request.params.vendor),
      );
      return result === null ? reply : result.value;
    },
  );

  api.get(
    '/api/catalog/:source/image',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags,
        description:
          'A model’s picture as the source has it, fetched and cached by the server, for a picker before anything is imported.',
        params: SourceParams,
        querystring: Type.Object({ key: ModelKey }),
        response: {
          200: {
            description: 'The picture.',
            content: Object.fromEntries([
              ['image/png', { schema: { type: 'string', format: 'binary' } }],
            ]),
          },
          ...errors,
        },
      },
    },
    async (request, reply) => {
      const result = await run(reply, request.params.source, () =>
        deps.catalog.image(request.params.source, request.query.key),
      );
      if (result === null) return reply;
      const image = result.value;
      if (image === null) {
        return reply.code(404).send(fail('image_not_found', 'The model has no picture'));
      }
      return reply
        .type(image.mediaType)
        .header('cache-control', 'private, max-age=3600')
        .send(Buffer.from(image.bytes));
    },
  );

  const Profile = Type.Object({
    key: Type.String(),
    name: Type.String(),
    variant: Type.String(),
    mode: ProfileMode,
    action: Action,
    changes: Type.Array(Type.String()),
    bed: BedView,
    ownBed: Type.Boolean({ description: 'Whether its bed differs from the model’s.' }),
  });

  api.post(
    '/api/catalog/:source/import/preview',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags,
        description:
          'What importing these models and nozzle variants would do: per model and profile `create`, `update` with the fields that change, or `unchanged`. Nothing is stored.',
        params: SourceParams,
        body: Picks,
        response: {
          200: Type.Object({
            release: Release,
            models: Type.Array(
              Type.Object({
                key: Type.String(),
                vendor: Type.String(),
                name: Type.String(),
                technology: Technology,
                variants: Type.Array(Type.String()),
                bed: BedView,
                action: Action,
                changes: Type.Array(Type.String()),
                profiles: Type.Array(Profile),
              }),
            ),
            failed: Type.Array(Failure),
          }),
          ...errors,
        },
      },
    },
    async (request, reply) => {
      const result = await run(reply, request.params.source, () =>
        deps.catalog.preview(request.params.source, request.body.models),
      );
      if (result === null) return reply;
      const preview = result.value;
      return {
        ...preview,
        models: preview.models.map((model) => ({
          ...model,
          bed: bedView(model.bed),
          profiles: model.profiles.map((profile) => ({ ...profile, bed: bedView(profile.bed) })),
        })),
      };
    },
  );

  api.post(
    '/api/catalog/:source/import',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags,
        description:
          'Imports these models and nozzle variants, each model in its own transaction. Existing rows from the same source are updated, nothing is deleted. When the source stops answering midway, `stopped` says why and what was imported until then stays.',
        params: SourceParams,
        body: Picks,
        response: {
          200: Type.Object({
            release: Release,
            imported: Type.Array(
              Type.Object({
                key: Type.String(),
                modelId: Type.String(),
                created: Type.Boolean(),
                profiles: Type.Array(
                  Type.Object({ key: Type.String(), id: Type.String(), created: Type.Boolean() }),
                ),
              }),
            ),
            failed: Type.Array(Failure),
            stopped: Nullable(Stop),
          }),
          ...errors,
        },
      },
    },
    async (request, reply) => {
      const result = await run(reply, request.params.source, () =>
        deps.catalog.import(request.params.source, request.body.models),
      );
      if (result === null) return reply;
      const { stopped } = result.value;
      return { ...result.value, stopped: stopped === null ? null : stopAnswer(stopped).body };
    },
  );
}
