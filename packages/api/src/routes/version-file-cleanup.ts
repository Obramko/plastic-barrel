import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { SETTINGS } from '@plastic-barrel/core';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import type { VersionFileCleanup } from '../version-file-cleanup.ts';

/** The limits of a whole-number setting, for a query that stands in for it. */
function limits(setting: 'versionFilesKeep' | 'versionFilesKeepDays') {
  const { type } = SETTINGS[setting];
  return type.kind === 'integer' ? { minimum: type.minimum, maximum: type.maximum } : {};
}

/** What the cleanup of old plate version files would free (version file cleanup spec 4). */
export function versionFileCleanupRoutes(
  app: FastifyInstance,
  deps: { service: Pick<VersionFileCleanup, 'preview'> },
): void {
  app.withTypeProvider<TypeBoxTypeProvider>().get(
    '/api/files/version-cleanup',
    {
      config: { permission: 'settings.manage' },
      schema: {
        tags: ['settings'],
        summary: 'What a cleanup of old plate version files would free',
        description:
          'How many plate versions would lose their sliced files and slicer projects if the cleanup ran now, and the bytes that would leave the storage. It deletes nothing and answers with `versionFilesCleanup` on or off; with it on, the cleanup runs every hour. The current version of a plate, one a person marked as current and one a print or a send still uses always keep their files.',
        querystring: Type.Object({
          keep: Type.Optional(
            Type.Integer({
              ...limits('versionFilesKeep'),
              description: 'Stands in for `versionFilesKeep`; the farm’s own when left out.',
            }),
          ),
          days: Type.Optional(
            Type.Integer({
              ...limits('versionFilesKeepDays'),
              description: 'Stands in for `versionFilesKeepDays`; the farm’s own when left out.',
            }),
          ),
        }),
        response: {
          200: Type.Object({
            versions: Type.Integer({ description: 'The versions that would lose their files.' }),
            plates: Type.Integer({ description: 'The plates those versions belong to.' }),
            bytes: Type.Number({
              description:
                'The bytes that would leave the storage; a file something else also uses counts as 0.',
            }),
          }),
        },
      },
    },
    (request) => deps.service.preview(request.query),
  );
}
