import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { type Clock, currentVersion, printableVersion, sameParts } from '@plastic-barrel/core';
import {
  CatalogRuleError,
  type PlateFileRepository,
  type PlateRepository,
  type PlateWithVersions,
  type PrintRunRepository,
  type QueueRepository,
  type StoredPlateVersion,
} from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { ErrorBody, IdParams } from '../schemas.ts';
import { PlateSchema, plateOut } from './plates.ts';

export interface PlateVersionDeps {
  plates: PlateRepository;
  plateFiles: PlateFileRepository;
  runs: PrintRunRepository;
  queues: QueueRepository;
  clock: Clock;
  /** Stops the sends of a deleted version to printers. */
  versionDropped: (versionId: string) => Promise<void>;
}

const VersionNotFound = fail('version_not_found', 'No such plate version');
const PartsDiffer = fail(
  'parts_differ',
  'Queue rows print this plate, and that version makes other parts than they do',
);

/**
 * Whether queue rows hold the plate while `next` would make other parts than its current version
 * does (plate current version spec 4.3): a row's plates make the same parts.
 */
async function breaksRows(
  queues: QueueRepository,
  plate: PlateWithVersions,
  next: StoredPlateVersion | null,
): Promise<boolean> {
  const now = currentVersion(plate, plate.versions);
  if (next === null || now === null || sameParts(now, next)) return false;
  return (await queues.plateRows(plate.id)).length > 0;
}

/** Marking a plate version current and deleting a version (plate current version spec 4.3, 5). */
export function plateVersionRoutes(app: FastifyInstance, deps: PlateVersionDeps): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['plates'];

  api.put(
    '/api/plates/:id/current-version',
    {
      config: { permission: 'files.confirm' },
      schema: {
        tags,
        description:
          'Marks one of the plate’s versions as current: new prints, sends to printers and re-slice matching use it until a new version that can print arrives. 409 `version_not_printable` for a version without its file, print time or bed temperature, `parts_differ` for one that makes other parts while queue rows print the plate. 404 `version_not_found` for a deleted version or one of another plate.',
        params: IdParams,
        body: Type.Object({ versionId: Type.String({ format: 'uuid' }) }),
        response: { 200: PlateSchema, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const plate = await deps.plates.get(request.params.id);
      if (plate === null) return reply.code(404).send(fail('plate_not_found', 'No such plate'));
      const version = plate.versions.find((v) => v.id === request.body.versionId);
      if (version === undefined) return reply.code(404).send(VersionNotFound);
      if (printableVersion([version]) === null) {
        return reply
          .code(409)
          .send(
            fail(
              'version_not_printable',
              'This version has no file, print time or bed temperature',
            ),
          );
      }
      if (await breaksRows(deps.queues, plate, version)) return reply.code(409).send(PartsDiffer);
      try {
        return plateOut(await deps.plates.choose(plate.id, version.id));
      } catch (error) {
        if (error instanceof CatalogRuleError && error.code === 'not_found') {
          return reply.code(404).send(VersionNotFound);
        }
        throw error;
      }
    },
  );

  api.delete(
    '/api/plate-versions/:id',
    {
      config: { permission: 'files.confirm' },
      schema: {
        tags,
        description:
          'Deletes a version: its files go, it leaves the plate and never prints again, and print history keeps it with its number. When it was current, the newest version that can print becomes current. Sends of it to printers stop; copies on printers stay. Answers the plate. 409 `last_version` for the plate’s only version, `version_in_use` while a print uses it, `parts_differ` when the version that would become current makes other parts while queue rows print the plate. 404 `version_not_found`.',
        params: IdParams,
        response: { 200: PlateSchema, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const found = await deps.plates.version(request.params.id);
      if (found === null || found.deletedAt !== null) return reply.code(404).send(VersionNotFound);
      const plate = await deps.plates.get(found.plateId);
      if (plate === null) return reply.code(404).send(VersionNotFound);
      if (plate.versions.length <= 1) {
        return reply.code(409).send(fail('last_version', 'The plate’s only version stays'));
      }
      const open = await deps.runs.openRuns();
      if (open.some((run) => run.versionId === found.id)) {
        return reply.code(409).send(fail('version_in_use', 'A print uses this version'));
      }
      const left = plate.versions.filter((v) => v.id !== found.id);
      const chosen = plate.chosenVersionId === found.id ? null : plate.chosenVersionId;
      const next = currentVersion({ chosenVersionId: chosen }, left);
      if (await breaksRows(deps.queues, plate, next)) return reply.code(409).send(PartsDiffer);
      // Files first: a stop between the two leaves a version marked "file deleted" to delete again.
      const at = deps.clock.now();
      // The cleanup of old versions leaves a picture and a project, so this runs for those too.
      await deps.plateFiles.deleteFiles(found.id, at);
      await deps.plates.markDeleted(found.id, at);
      await deps.versionDropped(found.id);
      const after = await deps.plates.get(plate.id);
      if (after === null) return reply.code(404).send(VersionNotFound);
      return plateOut(after);
    },
  );
}
