import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { currentVersion, type FarmHooks, QueueRuleError } from '@plastic-barrel/core';
import {
  CatalogRuleError,
  type PlateRepository,
  type PlateWithVersions,
  type QueueRepository,
  type StoredPlateVersion,
} from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { DisplayName, ErrorBody, IdParams, RepeatsSchema, repeatsOut, Tags } from '../schemas.ts';
import { type CatalogSubject, sendCatalogRuleError } from './catalog-rules.ts';
import { announceQueues, may, QueueRowSchema, sendRuleError } from './queues.ts';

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
  repeats: RepeatsSchema,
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
    description:
      'When a person or the cleanup of old versions deleted its sliced files; null while it has them.',
  }),
  sentByName: Type.Union([Type.String(), Type.Null()], {
    description:
      'The username of the person who sent the file it was made from, through the browser, the API, their slicer address or a printer import; null when the sender is unknown or their account is gone.',
  }),
  thumbnailUrl: Type.Union([Type.String(), Type.Null()], {
    description:
      'Where the picture its file carried can be read, `/api/plate-versions/{id}/files/thumbnail`; null when the file had none. The picture never changes, so it may be cached.',
  }),
  project: Type.Union(
    [
      Type.Object({
        plate: Type.Union([Type.Integer(), Type.Null()], {
          description:
            'The number of the plate of the project the version was sliced from; null when none matched.',
        }),
        checked: Type.Boolean({ description: 'Whether the server could read the project.' }),
      }),
      Type.Null(),
    ],
    {
      description:
        'The slicer project attached to the version, read at `/api/plate-versions/{id}/project`; null without one.',
    },
  ),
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

export const PlateSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.String(),
  printerProfileId: Type.String({ format: 'uuid' }),
  requiredTags: Type.Array(Type.String()),
  service: Type.Boolean({
    description:
      'A service plate, such as a bed-cleaning print (plain printing 9): it yields no parts, the scheduler never picks it and order, part and product pages never offer it. Fixed when the plate is made.',
  }),
  archived: Type.Boolean(),
  clearsItself: Type.Boolean({
    description:
      'Whether the code of the plate takes the parts off the bed by itself, as a person said. It counts while the current version has `repeats`: a print that ends complete then waits for no clear. Off for a plate nobody said it of.',
  }),
  versions: Type.Array(VersionSchema, {
    description: 'Every version that was not deleted, oldest first.',
  }),
  currentVersionId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()], {
    description:
      'The version new work prints: the one a person marked as current, else the newest that can print; null when none can.',
  }),
  lastPrintedAt: Type.Union([Type.String({ format: 'date-time' }), Type.Null()], {
    description:
      'When the newest complete print of any of its versions started; null when none has finished.',
  }),
  waitsForFile: Type.Boolean({
    description:
      'Whether it was made for a filled bed (`POST /api/plates/fill`) whose file has not come: it has no version and does not print.',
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
    repeats: repeatsOut(version.repeat),
    yields: version.yields,
    slots: version.slots,
    roles: version.roles,
    hasFile: version.hasFile,
    unmapped: version.unmapped,
    pauseChanges: version.pauseChanges,
    filesDeletedAt: version.filesDeletedAt?.toISOString() ?? null,
    sentByName: version.sentByName,
    project: version.project,
    thumbnailUrl: version.hasThumbnail ? `/api/plate-versions/${version.id}/files/thumbnail` : null,
  };
}

export function plateOut(plate: PlateWithVersions) {
  return {
    id: plate.id,
    name: plate.name,
    printerProfileId: plate.printerProfileId,
    requiredTags: plate.requiredTags,
    service: plate.service,
    archived: plate.archived,
    clearsItself: plate.clearsItself,
    versions: plate.versions.map(versionOut),
    currentVersionId: currentVersion(plate, plate.versions)?.id ?? null,
    lastPrintedAt: plate.lastPrintedAt?.toISOString() ?? null,
    waitsForFile: plate.waitsForFile,
  };
}

/**
 * Plates and their versions, read-only apart from a plate's name, tags, printer profile and
 * archiving (M2a spec 2.5). Plates and versions are made by confirming an upload
 * (`POST /api/uploads/{id}/confirm`, M2b spec 2.4).
 */
export function plateRoutes(
  app: FastifyInstance,
  deps: {
    plates: PlateRepository;
    queues: QueueRepository;
    hooks: FarmHooks;
    /** Whether the plate clears itself has changed, which a print under way counts with. */
    plateChanged: (plateId: string) => Promise<void>;
    onHookError: (error: unknown, tap: string) => void;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['plates'];
  const manage = { permission: 'catalog.manage' } as const;

  async function handle<T>(reply: FastifyReply, work: () => Promise<T>) {
    try {
      return await work();
    } catch (error) {
      if (error instanceof CatalogRuleError) return sendCatalogRuleError(reply, error, subject);
      if (error instanceof QueueRuleError) {
        if (error.code === 'not_found') {
          return reply.code(404).send(fail('plate_not_found', 'No such plate'));
        }
        return sendRuleError(reply, error);
      }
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

  api.get(
    '/api/plates/:id/rows',
    {
      config: { permission: 'queues.view' },
      schema: {
        tags,
        description:
          'The queue rows that print the plate, done ones too, each with its queue and the name of the queue’s location or printer (scheduler rethink spec 5). Archiving a plate asks what these rows do.',
        params: IdParams,
        response: {
          200: Type.Array(
            Type.Object({
              row: QueueRowSchema,
              queue: Type.Object({
                id: Type.String({ format: 'uuid' }),
                owner: Type.Object({
                  kind: Type.Union([Type.Literal('location'), Type.Literal('printer')]),
                  id: Type.String({ format: 'uuid' }),
                }),
                preset: Type.Union([
                  Type.Literal('manual'),
                  Type.Literal('day'),
                  Type.Literal('night'),
                  Type.Literal('rest'),
                  Type.Null(),
                ]),
                name: Type.Union([Type.String(), Type.Null()]),
              }),
              ownerName: Type.String(),
            }),
          ),
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      if ((await deps.plates.get(request.params.id)) === null) {
        return reply.code(404).send(fail('plate_not_found', 'No such plate'));
      }
      return deps.queues.plateRows(request.params.id);
    },
  );

  api.patch(
    '/api/plates/:id',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Renames a plate, changes its required tags, says whether its code clears it, archives or restores it; fields left out stay. Archiving a plate that queue rows print (`GET /api/plates/{id}/rows`) answers 409 `plate_in_rows` unless `rows` says what they do, which also takes the permission to change those rows (403 `missing_permission`). A replacement that is archived answers 400 `plate_archived`, one that makes other parts 400 `mixed_parts`.',
        params: IdParams,
        body: Type.Object({
          name: Type.Optional(DisplayName),
          requiredTags: Type.Optional(Tags),
          archived: Type.Optional(Type.Boolean()),
          clearsItself: Type.Optional(Type.Boolean()),
          rows: Type.Optional(
            Type.Union(
              [
                Type.Object({ action: Type.Literal('remove') }),
                Type.Object({
                  action: Type.Literal('replace'),
                  plateId: Type.String({ format: 'uuid' }),
                }),
              ],
              {
                description:
                  'What the rows that print the plate do when it is archived: `remove` takes it out of them, and a row left with no plate leaves its queue; `replace` puts `plateId`, a plate that makes the same parts, in its place. Ignored unless the plate is being archived.',
              },
            ),
          ),
        }),
        response: {
          200: PlateSchema,
          400: ErrorBody,
          403: ErrorBody,
          404: ErrorBody,
          409: ErrorBody,
        },
      },
    },
    async (request, reply) =>
      handle(reply, async () => {
        const { rows: choice, ...changes } = request.body;
        const plate = await deps.plates.get(request.params.id);
        if (plate === null) throw new CatalogRuleError('not_found', 'No such plate');
        if (changes.archived === true && !plate.archived) {
          const rows = await deps.queues.plateRows(plate.id);
          if (rows.length > 0) {
            if (choice === undefined) {
              return reply
                .code(409)
                .send(
                  fail(
                    'plate_in_rows',
                    'Queue rows print this plate; say whether to remove it from them or replace it',
                  ),
                );
            }
            if (rows.some((entry) => !may(request, entry.queue.owner, 'rows'))) {
              return reply
                .code(403)
                .send(fail('missing_permission', 'Missing permission for the rows of this plate'));
            }
          }
          const changed = await deps.queues.archivePlate(
            plate.id,
            choice?.action === 'replace' ? choice.plateId : null,
          );
          await announceQueues(deps.hooks, changed, deps.onHookError);
        }
        const updated = await deps.plates.update(plate.id, changes);
        if (updated.clearsItself !== plate.clearsItself) await deps.plateChanged(plate.id);
        return plateOut(updated);
      }),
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
