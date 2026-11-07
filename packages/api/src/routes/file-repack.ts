import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { ErrorBody, fail } from '../errors.ts';
import { NothingToRepackError, RepackRunningError, type RepackService } from '../file-repack.ts';

const Status = Type.Object({
  state: Type.Union([Type.Literal('idle'), Type.Literal('running'), Type.Literal('cancelling')]),
  pending: Type.Object(
    {
      files: Type.Integer(),
      bytes: Type.Number({ description: 'Their plain size.' }),
      neededBytes: Type.Number({ description: 'The disk space unpacking them adds; else 0.' }),
    },
    { description: 'The stored gcode files that differ from the storage settings.' },
  ),
  run: Type.Union([
    Type.Object(
      {
        doneFiles: Type.Integer(),
        totalFiles: Type.Integer(),
        doneBytes: Type.Number({ description: 'Plain bytes handled, failed files included.' }),
        totalBytes: Type.Number(),
        failedFiles: Type.Integer(),
        etaSeconds: Type.Union([Type.Integer(), Type.Null()], {
          description: 'The time left; null until the first file is done and after the end.',
        }),
        stopped: Type.Union(
          [
            Type.Literal('finished'),
            Type.Literal('cancelled'),
            Type.Literal('storage_full'),
            Type.Null(),
          ],
          { description: 'How the run ended; null while it lasts.' },
        ),
      },
      { description: 'The run under way, or the last one since the server started.' },
    ),
    Type.Null(),
  ]),
});

/** Repack: bringing stored gcode files in line with the storage settings (design section 5). */
export function fileRepackRoutes(app: FastifyInstance, deps: { service: RepackService }): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['settings'];
  const { service } = deps;

  api.get(
    '/api/files/repack',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags,
        summary: 'How stored gcode files stand against the storage settings',
        description:
          'How many stored gcode files differ from `gcodeCompress` and `gcodeCompressLevel`, and the run under way or the last one. `file_repack_changed` on the event stream reports the same body.',
        response: { 200: Status },
      },
    },
    () => service.status(),
  );

  api.post(
    '/api/files/repack',
    {
      config: { permission: 'settings.manage' },
      schema: {
        tags,
        summary: 'Repack stored gcode files',
        description:
          'Starts bringing stored gcode files in line with the settings, one file at a time, in the background. 409 `repack_running` during a run, 409 `repack_nothing` when every file is in line.',
        response: { 202: Status, 409: ErrorBody },
      },
    },
    async (_request, reply) => {
      try {
        return reply.code(202).send(await service.start());
      } catch (error) {
        if (error instanceof RepackRunningError) {
          return reply.code(409).send(fail('repack_running', error.message));
        }
        if (error instanceof NothingToRepackError) {
          return reply.code(409).send(fail('repack_nothing', error.message));
        }
        throw error;
      }
    },
  );

  api.delete(
    '/api/files/repack',
    {
      config: { permission: 'settings.manage' },
      schema: {
        tags,
        summary: 'Cancel a repack',
        description:
          'Stops the run after the file it is on; the files done stay as they are. Answers 204 with no run too.',
        response: { 204: Type.Null() },
      },
    },
    async (_request, reply) => {
      service.cancel();
      return reply.code(204).send(null);
    },
  );
}
