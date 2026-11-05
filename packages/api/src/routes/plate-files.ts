import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { effectiveSettings, pathTokens, printerPath } from '@plastic-barrel/core';
import type {
  AccountRepository,
  ColourRepository,
  CustomerRepository,
  FileStore,
  PlateFileRepository,
  PlateRepository,
  PlateUploadRepository,
  PrinterModelRepository,
  ProductRepository,
  SettingsRepository,
  StoredPlateVersion,
  VersionFileRole,
} from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { sendStored } from '../files.ts';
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
  accounts: AccountRepository;
}

/**
 * The path the farm's template and prefix give a version on a printer that takes UTF-8 names
 * (M2b spec 3.1); a printer's own prefix or ASCII names come with the files on printers.
 */
async function farmPath(
  deps: PlateFileDeps,
  plate: { name: string; printerProfileId: string },
  version: StoredPlateVersion,
): Promise<string> {
  const settings = effectiveSettings(await deps.settings.farm(), {});
  const [profiles, products, customers, filamentProfiles] = await Promise.all([
    deps.models.listProfiles(),
    deps.products.list(),
    deps.customers.list(),
    deps.colours.listProfiles({ printerProfileId: plate.printerProfileId }),
  ]);
  const customerNames = new Map(customers.map((customer) => [customer.id, customer.name]));
  const materials = new Map(filamentProfiles.map((profile) => [profile.id, profile.material]));
  const tokens = pathTokens({
    plateName: plate.name,
    versionNumber: version.number,
    versionCreatedAt: version.createdAt,
    timeZone: settings.timeZone,
    profileName: profiles.find((profile) => profile.id === plate.printerProfileId)?.name ?? '',
    slotMaterials: version.slots.map((slot) => materials.get(slot.filamentProfileId) ?? ''),
    products: products.map((product) => ({
      name: product.name,
      customerName:
        product.customerId === null ? null : (customerNames.get(product.customerId) ?? null),
      partIds: product.lines.map((line) => line.partId),
    })),
    yieldedPartIds: Object.keys(version.yields),
    sharedFolderName: settings.sharedFolderName,
  });
  return `${printerPath(settings.printerPathTemplate, settings.printerPathPrefix, tokens, true)}.gcode`;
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
      config: { permission: 'authenticated' },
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
      const users =
        upload?.decidedBy == null ? null : await deps.accounts.getUser(upload.decidedBy);
      const profiles = upload?.source === 'slicer' ? await deps.models.listProfiles() : [];
      return {
        original: await info('original'),
        marked: await info('marked'),
        thumbnail: await info('thumbnail'),
        printerPath: await farmPath(deps, found.plate, found.version),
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
