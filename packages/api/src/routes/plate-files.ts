import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { Clock } from '@plastic-barrel/core';
import type {
  AccountRepository,
  ColourRepository,
  CustomerRepository,
  FileStore,
  PlateFileRepository,
  PlateRepository,
  PlateUploadRepository,
  PlateVersionProjectRepository,
  PrinterModelRepository,
  PrintRunRepository,
  ProductRepository,
  SettingsRepository,
  VersionFileRole,
} from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { sendStored } from '../files.ts';
import { versionPath } from '../printer-files.ts';
import { ErrorBody, IdParams } from '../schemas.ts';

const FileInfo = Type.Union([
  Type.Object({
    sizeBytes: Type.Integer(),
    url: Type.String({ description: 'Where to download it.' }),
  }),
  Type.Null(),
]);

const Role = Type.Union([
  Type.Literal('original'),
  Type.Literal('marked'),
  Type.Literal('thumbnail'),
]);

interface PlateFileDeps {
  plates: PlateRepository;
  plateFiles: PlateFileRepository;
  files: FileStore;
  settings: SettingsRepository;
  models: PrinterModelRepository;
  products: ProductRepository;
  customers: CustomerRepository;
  colours: ColourRepository;
  uploads: PlateUploadRepository;
  versionProjects: PlateVersionProjectRepository;
  accounts: AccountRepository;
  runs: PrintRunRepository;
  clock: Clock;
}

/** The download name of a version's file: "Wand handles x4 v3.gcode", or `.png` for the picture. */
function downloadName(
  plateName: string,
  number: number,
  role: VersionFileRole,
  mediaType: string,
): string {
  const extension = role === 'thumbnail' ? (mediaType === 'image/jpeg' ? 'jpg' : 'png') : 'gcode';
  return `${plateName} v${number}.${extension}`;
}

/** A plate version's files (M2b spec 2.5): their sizes, the path printers get, the downloads. */
export function plateFileRoutes(app: FastifyInstance, deps: PlateFileDeps): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['plates'];
  const VersionNotFound = fail('version_not_found', 'No such plate version');

  async function find(versionId: string) {
    const version = await deps.plates.version(versionId);
    if (version === null) return null;
    const plate = await deps.plates.get(version.plateId);
    return plate === null ? null : { version, plate };
  }

  api.get(
    '/api/plate-versions/:id/files',
    {
      config: { permission: 'catalog.view' },
      schema: {
        tags,
        description:
          'A plate version’s files: the original as uploaded, the marked copy printers get and the thumbnail, each null when the version lacks it, and `printerPath`, where the farm’s template and prefix put the file on a printer that takes UTF-8 names.',
        params: IdParams,
        response: {
          200: Type.Object({
            original: FileInfo,
            marked: FileInfo,
            thumbnail: FileInfo,
            project: Type.Union([
              Type.Object(
                {
                  sizeBytes: Type.Integer(),
                  url: Type.String({ description: 'Where to download it.' }),
                  plate: Type.Union([Type.Integer(), Type.Null()], {
                    description: 'The plate of the project the version was sliced from, from 1.',
                  }),
                  checked: Type.Boolean({
                    description:
                      'False for a layout the farm does not read yet, such as PrusaSlicer’s.',
                  }),
                  slicer: Type.Object({
                    name: Type.Union([Type.String(), Type.Null()]),
                    version: Type.Union([Type.String(), Type.Null()]),
                  }),
                  differences: Type.Array(
                    Type.Object({
                      key: Type.String(),
                      project: Type.String(),
                      file: Type.String(),
                    }),
                    {
                      description:
                        'Global settings that differed from the file when it was attached.',
                    },
                  ),
                  attachedBy: Type.Union([Type.String(), Type.Null()]),
                  attachedAt: Type.String({ format: 'date-time' }),
                },
                {
                  description:
                    'The slicer project 3MF of the version (plate version project design).',
                },
              ),
              Type.Null(),
            ]),
            printerPath: Type.String(),
            origin: Type.Union([
              Type.Object(
                {
                  source: Type.Union([
                    Type.Literal('browser'),
                    Type.Literal('api'),
                    Type.Literal('slicer'),
                    Type.Literal('printer'),
                  ]),
                  slicer: Type.Union([Type.String(), Type.Null()]),
                  fileName: Type.String(),
                  sentThrough: Type.Union([Type.String(), Type.Null()], {
                    description: 'The printer profile of the slicer address it came through.',
                  }),
                  receivedAt: Type.String({ format: 'date-time' }),
                  linkedBy: Type.Union([Type.String(), Type.Null()], {
                    description: 'Who linked it; null for a version made by itself.',
                  }),
                },
                { description: 'Where the version’s file came from and who linked it.' },
              ),
              Type.Null(),
            ]),
          }),
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const found = await find(request.params.id);
      if (found === null) return reply.code(404).send(VersionNotFound);
      const hashes = await deps.plateFiles.files(found.version.id);
      const info = async (role: VersionFileRole) => {
        const sha = hashes[role];
        const file = sha === null ? null : await deps.files.stat(sha);
        return file === null
          ? null
          : {
              sizeBytes: file.sizeBytes,
              url: `/api/plate-versions/${found.version.id}/files/${role}`,
            };
      };
      const upload = await deps.uploads.byVersion(found.version.id);
      const stored = await deps.versionProjects.get(found.version.id);
      const projectFile = stored === null ? null : await deps.files.stat(stored.sha256);
      const attacher =
        stored?.attachedBy == null ? null : await deps.accounts.getUser(stored.attachedBy);
      const users =
        upload?.decidedBy == null ? null : await deps.accounts.getUser(upload.decidedBy);
      const profiles = upload?.source === 'slicer' ? await deps.models.listProfiles() : [];
      return {
        original: await info('original'),
        marked: await info('marked'),
        thumbnail: await info('thumbnail'),
        project:
          stored === null || projectFile === null
            ? null
            : {
                sizeBytes: projectFile.sizeBytes,
                url: `/api/plate-versions/${found.version.id}/project`,
                plate: stored.plateIndex,
                checked: stored.slicer.checked,
                slicer: { name: stored.slicer.name, version: stored.slicer.version },
                differences: stored.differences,
                attachedBy: attacher?.username ?? null,
                attachedAt: stored.attachedAt.toISOString(),
              },
        printerPath: await versionPath(deps, found.plate, found.version),
        origin:
          upload === null
            ? null
            : {
                source: upload.source,
                slicer: upload.analysis.slicer.name,
                fileName: upload.originalName,
                sentThrough:
                  upload.source === 'slicer'
                    ? (upload.proposal.mismatch?.sentThrough ??
                      profiles.find((p) => p.id === upload.proposal.profileId)?.name ??
                      null)
                    : null,
                receivedAt: upload.createdAt.toISOString(),
                linkedBy: users?.username ?? null,
              },
      };
    },
  );

  api.delete(
    '/api/plate-versions/:id/files',
    {
      config: { permission: 'files.confirm' },
      schema: {
        tags,
        description:
          'Deletes the files of an old version (M2b spec 2.5). The version stays with `filesDeletedAt`, cannot be printed any more, and the storage drops the bytes once nothing else uses them. Files on printers stay. 409 `newest_version` for the plate’s newest version, `version_in_use` while a run that has not ended uses it. 404 `version_not_found`.',
        params: IdParams,
        response: { 204: Type.Null(), 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const version = await deps.plates.version(request.params.id);
      if (version === null) {
        return reply.code(404).send(fail('version_not_found', 'No such plate version'));
      }
      const plate = await deps.plates.get(version.plateId);
      if (plate?.versions.at(-1)?.id === version.id) {
        return reply.code(409).send(fail('newest_version', 'This is the plate’s newest version'));
      }
      const open = await deps.runs.openRuns();
      if (open.some((run) => run.versionId === version.id)) {
        return reply.code(409).send(fail('version_in_use', 'A print uses this version'));
      }
      await deps.plateFiles.deleteFiles(version.id, deps.clock.now());
      return reply.code(204).send(null);
    },
  );

  api.get(
    '/api/plate-versions/:id/files/:role',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags,
        description:
          'Downloads one of a version’s files, named after the plate and the version ("Wand handles x4 v3.gcode"). 404 `version_file_not_found` when the version lacks it.',
        params: Type.Object({ id: Type.String({ format: 'uuid' }), role: Role }),
        response: { 404: ErrorBody, 410: ErrorBody },
      },
    },
    async (request, reply) => {
      const found = await find(request.params.id);
      if (found === null) return reply.code(404).send(VersionNotFound);
      const sha = (await deps.plateFiles.files(found.version.id))[request.params.role];
      const file = sha === null ? null : await deps.files.stat(sha);
      if (file === null) {
        return reply.code(404).send(fail('version_file_not_found', 'The version has no such file'));
      }
      return sendStored(request, reply, deps.files, file, {
        downloadName: downloadName(
          found.plate.name,
          found.version.number,
          request.params.role,
          file.mediaType,
        ),
      });
    },
  );
}
