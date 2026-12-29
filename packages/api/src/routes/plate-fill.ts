import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  type Clock,
  type FillObject,
  fillParts,
  PART_NAME_MAX,
  projectObjectName,
} from '@plastic-barrel/core';
import {
  CatalogRuleError,
  type FillBedRepository,
  type PlateFileRepository,
  type PlateRepository,
  type PrinterModelRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { ProjectRefusedError, type ProjectService } from '../projects.ts';
import { DisplayName, ErrorBody } from '../schemas.ts';
import { sendCatalogRuleError } from './catalog-rules.ts';

const Count = Type.Integer({ minimum: 1, maximum: 1000 });

const FillBody = Type.Object({
  versionId: Type.String({
    format: 'uuid',
    description: 'The plate version whose slicer project the parts are taken from.',
  }),
  projects: Type.Array(
    Type.Object({
      name: DisplayName,
      printerProfileId: Type.String({ format: 'uuid' }),
      objects: Type.Array(
        Type.Object({
          name: Type.String({ maxLength: 255 }),
          count: Count,
          renamedTo: Type.Optional(
            Type.String({
              maxLength: PART_NAME_MAX,
              description:
                'What the object is called in the project that is made. The farm knows its part by it when the bed is sent, and a part it does not know yet is proposed under this name. The parts of the farm keep their names.',
            }),
          ),
        }),
        {
          minItems: 1,
          maxItems: 200,
          description:
            'The objects of one set, named as in the version’s project, with the copies of each.',
        },
      ),
      counts: Type.Array(Count, {
        minItems: 1,
        maxItems: 50,
        uniqueItems: true,
        description: 'How many sets each bed of the project holds; one bed per count.',
      }),
    }),
    { minItems: 1, maxItems: 100 },
  ),
});

const FilledSchema = Type.Object({
  projects: Type.Array(
    Type.Object({
      name: Type.String({
        description:
          'What to name the beds after: the name asked for, with a number when the farm has it with another set, such as `Cat wand 2`.',
      }),
      fileName: Type.String({
        description:
          'The file name to save the project under, without `.3mf`. The farm knows a sent bed by it.',
      }),
      beds: Type.Array(
        Type.Object({
          id: Type.String({
            format: 'uuid',
            description: 'The bed, for `PUT /api/plates/fill/project`.',
          }),
          count: Type.Integer(),
          name: Type.String({ description: 'The name the bed must have in the project.' }),
          plateId: Type.String({ format: 'uuid' }),
          plateName: Type.String(),
          made: Type.Boolean({
            description: 'Whether the plate was made now; false for one the farm had already.',
          }),
        }),
      ),
    }),
    { description: 'The projects in the order they were asked for, with a bed per count.' },
  ),
});

/** The object under its new name, with the one it has in the version's project. */
function renamed(object: FillObject, to = ''): FillObject {
  const name = projectObjectName(to);
  return name === '' || name === object.name ? object : { ...object, name, source: object.name };
}

/** Plates for beds that a layout filled, before their files come (fill the plate design 6). */
export function plateFillRoutes(
  app: FastifyInstance,
  deps: {
    plates: Pick<PlateRepository, 'get' | 'version'>;
    plateFiles: Pick<PlateFileRepository, 'objects'>;
    models: Pick<PrinterModelRepository, 'getProfile'>;
    fillBeds: Pick<FillBedRepository, 'fill'>;
    projects: Pick<ProjectService, 'plateObjects'>;
    clock: Clock;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  api.post(
    '/api/plates/fill',
    {
      config: { permission: 'catalog.manage' },
      schema: {
        tags: ['plates'],
        description:
          'Gives each bed of the projects a plate before its G-code comes, all of them or none. A bed that holds what the source plate holds goes to that plate, one asked for before keeps its plate while that is active, and one named like a plate with the same parts goes to that plate; the others get a new plate named after the bed. A new plate has no version and does not print. The first file sent from the bed through a slicer address of the profile becomes its version 1 by itself, with the parts of the source version; name the project file and its beds as the answer says, and give the farm the file with `PUT /api/plates/fill/project`. Also needs `files.confirm` (403 `missing_permission`). 404 `version_not_found`; 404 `project_not_found` for a version without a project whose plate the farm knows; 400 `invalid_request` for an object that is not on that plate; 400 `unknown_profile`.',
        body: FillBody,
        response: { 200: FilledSchema, 400: ErrorBody, 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if (request.principal?.permissions.has('files.confirm') !== true) {
        return reply.code(403).send(fail('missing_permission', 'Missing permission files.confirm'));
      }
      const { versionId, projects } = request.body;
      const version = await deps.plates.version(versionId);
      const plate = version === null ? null : await deps.plates.get(version.plateId);
      if (version === null || plate === null) {
        return reply.code(404).send(fail('version_not_found', 'No such plate version'));
      }
      let copies: Awaited<ReturnType<ProjectService['plateObjects']>>;
      try {
        copies = await deps.projects.plateObjects(versionId);
      } catch (error) {
        if (!(error instanceof ProjectRefusedError)) throw error;
        copies = null;
      }
      if (copies === null) {
        return reply
          .code(404)
          .send(fail('project_not_found', 'The version has no project with its plate'));
      }
      const names = new Set(copies.map((object) => object.name));
      const missing = projects
        .flatMap((project) => project.objects)
        .find((object) => !names.has(object.name));
      if (missing !== undefined) {
        return reply
          .code(400)
          .send(fail('invalid_request', `The version’s plate has no object ${missing.name}`));
      }
      const source = {
        copies,
        objects: await deps.plateFiles.objects(versionId),
        yields: version.yields,
      };
      try {
        const filled = await deps.fillBeds.fill({
          source: {
            versionId,
            plateId: plate.id,
            printerProfileId: plate.printerProfileId,
            requiredTags: plate.requiredTags,
            objects: copies.map(({ name, copies: count }) => ({ name, count })),
          },
          projects: await Promise.all(
            projects.map(async ({ name, printerProfileId, objects, counts }) => {
              const profile = await deps.models.getProfile(printerProfileId);
              if (profile === null) {
                throw new CatalogRuleError('unknown_printer_profile', 'No such printer profile');
              }
              const known = fillParts(objects, source);
              return {
                name: name.trim(),
                profile,
                objects: known.map((object, index) => renamed(object, objects[index]?.renamedTo)),
                counts,
              };
            }),
          ),
          by: request.principal.userId,
          at: deps.clock.now(),
        });
        return { projects: filled };
      } catch (error) {
        if (error instanceof CatalogRuleError) {
          return sendCatalogRuleError(reply, error, { notFound: 'plate_not_found' });
        }
        throw error;
      }
    },
  );
}
