import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { describeSlicerSettings } from '@plastic-barrel/core';
import type {
  PlateRepository,
  PlateVersionProjectRepository,
  PlateVersionSettingsRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { ErrorBody, IdParams } from '../schemas.ts';

const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) =>
  Type.Union([schema, Type.Null()]);

const Profile = Type.Object({
  name: Nullable(Type.String()),
  base: Nullable(
    Type.String({ description: 'The slicer’s own profile it inherits from; null for none.' }),
  ),
});

const Setting = Type.Object({ key: Type.String(), value: Type.String() });

const SettingsAnswer = Type.Object({
  state: Type.Union([Type.Literal('read'), Type.Literal('not_written'), Type.Literal('unknown')], {
    description:
      '`read` when the settings are kept; `not_written` when the file carried no settings block, such as a file from another slicer; `unknown` when the file was not read, such as a version whose files were deleted before settings were kept.',
  }),
  slicer: Nullable(
    Type.Object({ name: Nullable(Type.String()), version: Nullable(Type.String()) }),
  ),
  profiles: Nullable(
    Type.Object(
      { print: Profile, filaments: Type.Array(Profile), printer: Profile },
      {
        description:
          'The print, filament (one per slot) and printer profiles the file was sliced with.',
      },
    ),
  ),
  changedFromBase: Nullable(
    Type.Object(
      {
        print: Type.Array(Type.String()),
        filaments: Type.Array(Type.Array(Type.String())),
        printer: Type.Array(Type.String()),
        ungrouped: Type.Array(Type.String(), {
          description:
            'The changed keys when the file does not say which profile each belongs to, as OrcaSlicer before 2.5 writes them into the gcode; print, filaments and printer are empty then.',
        }),
      },
      { description: 'The keys the person changed against the base profiles, per profile.' },
    ),
  ),
  settings: Nullable(
    Type.Array(
      Type.Object({
        key: Type.String(),
        value: Type.String(),
        cut: Type.Boolean({ description: 'Whether the value was longer than 64 KiB and is cut.' }),
      }),
      { description: 'Every key of the settings block with its value, by key.' },
    ),
  ),
  objectSettings: Nullable(
    Type.Array(
      Type.Object({
        name: Type.String(),
        copies: Type.Integer(),
        settings: Type.Array(Setting),
        parts: Type.Array(Type.Object({ name: Type.String(), settings: Type.Array(Setting) })),
        layerRanges: Type.Array(
          Type.Object({ minZ: Type.Number(), maxZ: Type.Number(), settings: Type.Array(Setting) }),
        ),
      }),
      {
        description:
          'From the version’s slicer project: the objects of its plate with the keys changed on them, their parts and their layer ranges. Null when the version has no project or it was not checked.',
      },
    ),
  ),
});

interface PlateVersionSettingsDeps {
  plates: PlateRepository;
  versionSettings: PlateVersionSettingsRepository;
  versionProjects: PlateVersionProjectRepository;
}

const NONE = { slicer: null, profiles: null, changedFromBase: null, settings: null };

/** The slicer settings of a plate version (plate version slicer settings design, "API"). */
export function plateVersionSettingsRoutes(
  app: FastifyInstance,
  deps: PlateVersionSettingsDeps,
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  api.get(
    '/api/plate-versions/:id/settings',
    {
      config: { permission: 'catalog.view' },
      schema: {
        tags: ['plates'],
        description:
          'The slicer settings the version’s file was sliced with, as the slicer wrote them into its settings block. A comparison of two versions is made from two such answers. 404 `version_not_found`.',
        params: IdParams,
        response: { 200: SettingsAnswer, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const version = await deps.plates.version(request.params.id);
      if (version === null) {
        return reply.code(404).send(fail('version_not_found', 'No such plate version'));
      }
      const row = await deps.versionSettings.get(version.id);
      const project = await deps.versionProjects.get(version.id);
      const objectSettings = project?.slicer.checked ? project.objectSettings : null;
      if (row === null) return { state: 'unknown' as const, ...NONE, objectSettings };
      if (row.settings === null) return { state: 'not_written' as const, ...NONE, objectSettings };
      const { settings } = row;
      const cut = new Set(settings.cut);
      return {
        state: 'read' as const,
        slicer: settings.slicer,
        ...describeSlicerSettings(settings),
        settings: Object.keys(settings.values)
          .sort()
          .map((key) => ({ key, value: settings.values[key] ?? '', cut: cut.has(key) })),
        objectSettings,
      };
    },
  );
}
