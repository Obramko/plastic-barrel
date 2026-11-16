import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  CatalogRuleError,
  type PlateRepository,
  type PlateWithVersions,
  type StoredPlateVersion,
} from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import Type from 'typebox';
import { DisplayName, ErrorBody, IdParams, Tags } from '../schemas.ts';
import { type CatalogSubject, sendCatalogRuleError } from './catalog-rules.ts';

const subject: CatalogSubject = { notFound: 'plate_not_found', inUse: 'plate_has_versions' };

export const VersionSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  number: Type.Integer({ minimum: 1 }),
  createdAt: Type.String({ format: 'date-time' }),
  durationS: Type.Union([Type.Integer(), Type.Null()], {
    description: 'The print time the slicer gives, in seconds; null when unknown.',
  }),
  historyS: Type.Union([Type.Number(), Type.Null()], {
    description:
      'The print time from the finished prints of this version: the median of the last five complete runs that skipped no object, in seconds (pauses left out). Null without such a run; the farm then plans with durationS.',
  }),
  bedTempC: Type.Union([Type.Integer(), Type.Null()]),
  yields: Type.Record(Type.String(), Type.Integer(), {
    description: 'How many of each part one print gives, by part id.',
  }),
  slots: Type.Array(
    Type.Object({
      slot: Type.Integer({ minimum: 0 }),
      filamentProfileId: Type.String({ format: 'uuid' }),
      grams: Type.Number(),
      feed: Type.Union([Type.Literal('tool'), Type.Literal('pause'), Type.Literal('unit')], {
        description:
          'How the slot reaches the nozzle: a tool of its own, a filament change at a pause, or a multi-material unit.',
      }),
      nozzleC: Type.Union([Type.Integer(), Type.Null()], {
        description:
          'The nozzle temperature the file gives the filament after the first layer, in °C; null when the file does not say.',
      }),
    }),
    { description: 'The filament slots as the file numbers them. A version has no colour.' },
  ),
  roles: Type.Array(
    Type.Object({
      partId: Type.String({ format: 'uuid' }),
      roleId: Type.String({ format: 'uuid' }),
      slot: Type.Integer(),
    }),
    { description: 'Which slot prints which colour of a part.' },
  ),
  hasFile: Type.Boolean({
    description:
      'Whether it has its file for printers (the marked copy); one without never prints.',
  }),
  filesDeletedAt: Type.Union([Type.String({ format: 'date-time' }), Type.Null()], {
    description: 'When a person deleted its files; null while it has them.',
  }),
  sentByName: Type.Union([Type.String(), Type.Null()], {
    description:
      'The username of the person who sent the file it was made from, through the browser, the API, their slicer address or a printer import; null when the sender is unknown or their account is gone.',
  }),
  thumbnailUrl: Type.Union([Type.String(), Type.Null()], {
    description:
      'Where the picture its file carried can be read, `/api/plate-versions/{id}/files/thumbnail`; null when the file had none. The picture never changes, so it may be cached.',
  }),
  pauseChanges: Type.Array(
    Type.Object({
      toSlot: Type.Union([Type.Integer(), Type.Null()]),
      share: Type.Union([Type.Number(), Type.Null()], {
        description:
          'The share of the print time before the change, from 0 to 1; null when unknown.',
      }),
      position: Type.Optional(
        Type.Union([Type.Number(), Type.Null()], {
          description:
            'The share of the file before the change, from 0 to 1; missing on a file read before it was kept.',
        }),
      ),
    }),
    { description: 'The filament changes at a pause, in file order.' },
  ),
  unmapped: Type.Array(
    Type.Object({
      partId: Type.String({ format: 'uuid' }),
      roleId: Type.String({ format: 'uuid' }),
    }),
    {
      description:
        'Colours of the parts it yields that its map leaves without a slot, such as a colour the part gained later; the scheduler ignores such a version.',
    },
  ),
});

/** How much of a person's attention a plate's prints take (scheduler spec 17.3). */
export const HassleSchema = Type.Union(
  [Type.Literal('calm'), Type.Literal('normal'), Type.Literal('hassle')],
  {
    description:
      "How much of a person's attention a print of the plate takes: how often someone has to come to the printer, and how fiddly its parts are to pick off and sort. `hassle` plates go first while someone on site said they have time; `calm` and `normal` ones while everyone is busy (scheduler spec 17.3 to 17.5). New plates are `normal`.",
  },
);

export const PlateSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.String(),
  printerProfileId: Type.String({ format: 'uuid' }),
  requiredTags: Type.Array(Type.String()),
  hassle: HassleSchema,
  service: Type.Boolean({
    description:
      'A service plate, such as a bed-cleaning print (plain printing 9): it yields no parts, the scheduler never picks it and order, part and product pages never offer it. Fixed when the plate is made.',
  }),
  archived: Type.Boolean(),
  versions: Type.Array(VersionSchema, { description: 'Every version, oldest first.' }),
  lastPrintedAt: Type.Union([Type.String({ format: 'date-time' }), Type.Null()], {
    description:
      'When the newest complete print of any of its versions started; null when none has finished.',
  }),
});

/** A version as the API shows it. */
export function versionOut(version: StoredPlateVersion) {
  return {
    id: version.id,
    number: version.number,
    createdAt: version.createdAt.toISOString(),
    durationS: version.durationS,
    historyS: version.historyS,
    bedTempC: version.bedTempC,
    yields: version.yields,
    slots: version.slots,
    roles: version.roles,
    hasFile: version.hasFile,
    unmapped: version.unmapped,
    pauseChanges: version.pauseChanges,
    filesDeletedAt: version.filesDeletedAt?.toISOString() ?? null,
    sentByName: version.sentByName,
    thumbnailUrl: version.hasThumbnail ? `/api/plate-versions/${version.id}/files/thumbnail` : null,
  };
}

function plateOut(plate: PlateWithVersions) {
  return {
    id: plate.id,
    name: plate.name,
    printerProfileId: plate.printerProfileId,
    requiredTags: plate.requiredTags,
    hassle: plate.hassle,
    service: plate.service,
    archived: plate.archived,
    versions: plate.versions.map(versionOut),
    lastPrintedAt: plate.lastPrintedAt?.toISOString() ?? null,
  };
}

/**
 * Plates and their versions, read-only apart from a plate's name, tags, hassle level, printer
 * profile and archiving (M2a spec 2.5). Plates and versions are made by confirming an upload
 * (`POST /api/uploads/{id}/confirm`, M2b spec 2.4).
 */
export function plateRoutes(app: FastifyInstance, deps: { plates: PlateRepository }): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['plates'];
  const manage = { permission: 'catalog.manage' } as const;

  async function handle<T>(reply: FastifyReply, work: () => Promise<T>) {
    try {
      return await work();
    } catch (error) {
      if (error instanceof CatalogRuleError) return sendCatalogRuleError(reply, error, subject);
      throw error;
    }
  }

  api.get(
    '/api/plates',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags,
        description:
          'Plates by name with every version, each with its thumbnail address and when it last printed. `archived` keeps only archived or only active ones. The answer is the whole catalog; a client filters, sorts and pages it.',
        querystring: Type.Object({ archived: Type.Optional(Type.Boolean()) }),
        response: { 200: Type.Array(PlateSchema) },
      },
    },
    async (request) => {
      const { archived } = request.query;
      return (await deps.plates.list(archived === undefined ? {} : { archived })).map(plateOut);
    },
  );

  api.get(
    '/api/plates/:id',
    {
      config: { permission: 'catalog.view' },
      schema: { tags, params: IdParams, response: { 200: PlateSchema, 404: ErrorBody } },
    },
    async (request, reply) => {
      const plate = await deps.plates.get(request.params.id);
      if (plate === null) {
        return sendCatalogRuleError(
          reply,
          new CatalogRuleError('not_found', 'No such plate'),
          subject,
        );
      }
      return plateOut(plate);
    },
  );

  api.patch(
    '/api/plates/:id',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Renames a plate, changes its required tags or its hassle level, archives or restores it; fields left out stay.',
        params: IdParams,
        body: Type.Object({
          name: Type.Optional(DisplayName),
          requiredTags: Type.Optional(Tags),
          hassle: Type.Optional(HassleSchema),
          archived: Type.Optional(Type.Boolean()),
        }),
        response: { 200: PlateSchema, 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) =>
      handle(reply, async () =>
        plateOut(await deps.plates.update(request.params.id, request.body)),
      ),
  );

  api.delete(
    '/api/plates/:id',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Deletes a plate without versions. One with versions answers 409 `plate_has_versions`; archive it instead.',
        params: IdParams,
        response: { 204: Type.Null(), 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) =>
      handle(reply, async () => {
        await deps.plates.delete(request.params.id);
        return reply.code(204).send(null);
      }),
  );

  api.put(
    '/api/plates/:id/printer-profile',
    {
      config: manage,
      schema: {
        tags,
        description:
          "Moves the plate to another printer profile (M2a spec 2.5). Each filament profile its versions' slots use moves to the one of the same name under the new printer profile, created with the same material and no links when missing; the tags stay. A same-named profile there with another material refuses the whole change with 409 `material_mismatch`. An unknown printer profile answers 400 `unknown_profile`.",
        params: IdParams,
        body: Type.Object({ printerProfileId: Type.String({ format: 'uuid' }) }),
        response: { 200: PlateSchema, 400: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) =>
      handle(reply, async () =>
        plateOut(
          await deps.plates.changePrinterProfile(request.params.id, request.body.printerProfileId),
        ),
      ),
  );
}
