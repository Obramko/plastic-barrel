import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { ImageRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { ErrorBody } from '../schemas.ts';

/** Pictures are addressed by their content, so an answer never changes and may be kept for a year. */
const IMMUTABLE = 'private, max-age=31536000, immutable';

/** Model pictures and printer photos, served by the manager itself (spec 3.2c, ADR 0012). */
export function imageRoutes(app: FastifyInstance, deps: { images: ImageRepository }): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  api.get(
    '/api/images/:id',
    {
      config: { permission: 'printers.view' },
      schema: {
        tags: ['printer models'],
        description:
          'A picture by its id, the SHA-256 of its bytes. The answer never changes, so it is cached for a year.',
        params: Type.Object({ id: Type.String({ pattern: '^[0-9a-f]{64}$' }) }),
        response: {
          200: {
            description: 'The picture.',
            content: Object.fromEntries(
              ['image/png', 'image/jpeg', 'image/webp'].map((type) => [
                type,
                { schema: { type: 'string', format: 'binary' } },
              ]),
            ),
          },
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const image = await deps.images.get(request.params.id);
      if (image === null) {
        return reply.code(404).send(fail('image_not_found', 'No such picture'));
      }
      return reply.type(image.mediaType).header('cache-control', IMMUTABLE).send(image.bytes);
    },
  );
}
