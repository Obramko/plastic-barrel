import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { checkPathPrefix, checkPathTemplate } from '@plastic-barrel/core';
import type {
  ColourRepository,
  CustomerRepository,
  PlateRepository,
  PrinterModelRepository,
  ProductRepository,
  SettingsRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { ErrorBody, fail } from '../errors.ts';
import { PrinterFileLookupError, type PrinterFileService, samplePath } from '../printer-files.ts';
import { SharedFolderSchema } from './printer-gcode-files.ts';

interface PrinterPathDeps {
  printerFileService: PrinterFileService;
  plates: PlateRepository;
  settings: SettingsRepository;
  models: PrinterModelRepository;
  products: ProductRepository;
  customers: CustomerRepository;
  colours: ColourRepository;
}

const PathAnswer = Type.Object({ path: Type.String() });

/** Where the farm's template and a printer's settings put a version's file (M2b spec 3.1). */
export function printerPathRoutes(app: FastifyInstance, deps: PrinterPathDeps): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['printers'];

  api.get(
    '/api/printers/:id/printer-path',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags,
        summary: 'The path of a version’s file on a printer',
        params: Type.Object({ id: Type.String({ format: 'uuid' }) }),
        querystring: Type.Object({ versionId: Type.String({ format: 'uuid' }) }),
        response: {
          200: Type.Object({ ...PathAnswer.properties, sharedFolder: SharedFolderSchema }),
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      try {
        const { id } = request.params;
        const service = deps.printerFileService;
        const path = await service.previewPath(id, request.query.versionId);
        return { path, sharedFolder: await service.sharedFolder(id) };
      } catch (error) {
        if (!(error instanceof PrinterFileLookupError)) throw error;
        return reply
          .code(404)
          .send(
            error.what === 'printer'
              ? fail('printer_not_found', 'No such printer')
              : fail('version_not_found', 'No such plate version'),
          );
      }
    },
  );

  api.post(
    '/api/printer-path/preview',
    {
      config: { permission: 'settings.manage' },
      schema: {
        tags,
        summary: 'The path a template and prefix would give the newest plate version',
        body: Type.Object({ template: Type.String(), prefix: Type.String() }),
        response: { 200: PathAnswer, 400: ErrorBody },
      },
    },
    async (request, reply) => {
      const { template, prefix } = request.body;
      if (!checkPathTemplate(template) || !checkPathPrefix(prefix)) {
        return reply.code(400).send(fail('invalid_setting', 'Not a template or prefix for paths'));
      }
      return { path: await samplePath(deps, template, prefix) };
    },
  );
}
