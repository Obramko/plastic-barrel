import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FileStore } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { sendStored } from '../files.ts';
import { ErrorBody } from '../schemas.ts';

/** Model pictures, printer photos and part pictures, served by the manager itself (spec 3.2c, ADR 0012). */
export function imageRoutes(app: FastifyInstance, deps: { files: FileStore }): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  api.get(
    '/api/images/:id',
    {
      config: { permission: 'printers.view', kiosk: true },
      schema: {
        tags: ['printer models'],
        description:
          'A picture by its id, the SHA-256 of its bytes. Only a file that a model, a printer or a part shows ' +
          'is served here. The answer never changes, so it is cached for a year. 410 `file_missing` ' +
          'when the stored bytes are gone.',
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
          410: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      // The file store holds more than pictures; only those a model, a printer or a part shows are
      // public here.
      const shown =
        (await deps.files.isUsed(id, { consumers: ['printer', 'printer_model'], role: 'photo' })) ||
        (await deps.files.isUsed(id, { consumers: ['part'], role: 'picture' }));
      const file = shown ? await deps.files.stat(id) : null;
      if (file === null) return reply.code(404).send(fail('image_not_found', 'No such picture'));
      return sendStored(request, reply, deps.files, file);
    },
  );
}
