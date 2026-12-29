import type { Readable } from 'node:stream';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { effectiveSettings, oneOffRemoveAt, oneOffStartBlock } from '@plastic-barrel/core';
import {
  type AccountRepository,
  CatalogRuleError,
  type ColourRepository,
  type FileKind,
  FileStorageError,
  type FileStore,
  type FillBedRepository,
  GCODE_KIND,
  type GcodeRefusal,
  gcodeRefusal,
  type OneOffUpload,
  type PartRepository,
  type PlateFileRepository,
  type PlateRepository,
  type PlateUpload,
  type PlateUploadRepository,
  type PrinterModelRepository,
  type SettingsRepository,
  type SlicerPlateLinkRepository,
  type StoredFile,
} from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import Type, { type Static } from 'typebox';
import { fail } from '../errors.ts';
import {
  FILE_ERROR_STATUS,
  type ReceivedFile,
  receiveNamedUpload,
  sendFileError,
  sendStored,
} from '../files.ts';
import { knownSince, readPlateMatching } from '../plate-matching.ts';
import { ErrorBody, IdParams, RepeatsSchema, repeatsOut } from '../schemas.ts';
import { UploadSessionError, type UploadSessions } from '../upload-sessions.ts';
import {
  type ReceiveResult,
  UploadInputError,
  UploadNotFoundError,
  type UploadService,
  UploadStateError,
} from '../uploads.ts';
import { sendCatalogRuleError } from './catalog-rules.ts';
import { VersionSchema, versionOut } from './plates.ts';
import { sendSessionError, sessionOut, UploadSessionSchema } from './upload-sessions.ts';

/** The media types a raw gcode body may say; anything else is sent as a multipart form. */
export const GCODE_MEDIA_TYPES = ['text/x-gcode', 'application/octet-stream'] as const;

const MIB = 1024 * 1024;

const REFUSALS: Record<GcodeRefusal, string> = {
  binary_gcode:
    'This is binary gcode (.bgcode), which Klipper does not read; export plain gcode from the slicer',
  three_mf: 'This is a 3MF project; slice it and upload the gcode',
  not_gcode: 'This is not a gcode file',
};

/**
 * Stores a gcode upload of a request within the farm's `gcodeMaxMiB`. A refused file throws a
 * `FileStorageError`; `refusal` then says why when the file was not gcode.
 */
export async function receiveGcode(
  request: FastifyRequest,
  deps: { files: FileStore; settings: SettingsRepository },
): Promise<{
  received: ReceivedFile | null;
  error: FileStorageError | null;
  refusal: GcodeRefusal | null;
}> {
  let refusal: GcodeRefusal | null = null;
  const kind: FileKind = {
    ...GCODE_KIND,
    detect: (head) => {
      refusal = gcodeRefusal(head);
      return refusal === null ? 'text/x-gcode' : null;
    },
  };
  const maxBytes = effectiveSettings(await deps.settings.farm(), {}).gcodeMaxMiB * MIB;
  try {
    return {
      received: await receiveNamedUpload(request, deps.files, kind, { maxBytes }),
      error: null,
      refusal,
    };
  } catch (error) {
    if (error instanceof FileStorageError) return { received: null, error, refusal };
    throw error;
  }
}

/**
 * Stores bytes as a gcode file under the farm's size limit; a refusal answers its code, the one
 * `sendGcodeError` would send, instead of throwing.
 */
export async function storeGcode(
  deps: Pick<UploadRouteDeps, 'files' | 'settings'>,
  source: Readable,
): Promise<{ file: StoredFile } | { refused: string; message: string }> {
  let refusal: GcodeRefusal | null = null;
  const kind: FileKind = {
    ...GCODE_KIND,
    detect: (head) => {
      refusal = gcodeRefusal(head);
      return refusal === null ? 'text/x-gcode' : null;
    },
  };
  const maxBytes = effectiveSettings(await deps.settings.farm(), {}).gcodeMaxMiB * MIB;
  try {
    return { file: await deps.files.put(source, kind, { maxBytes }) };
  } catch (error) {
    if (!(error instanceof FileStorageError)) throw error;
    if (error.code !== 'file_type_not_allowed')
      return { refused: error.code, message: error.message };
    const code = refusal ?? 'not_gcode';
    return { refused: code, message: REFUSALS[code] };
  }
}

/** Answers a refused gcode file: 415 with why it is not gcode, else the storage's own answer. */
export function sendGcodeError(
  reply: FastifyReply,
  error: FileStorageError,
  refusal: GcodeRefusal | null,
): FastifyReply {
  if (error.code === 'file_type_not_allowed') {
    const code = refusal ?? 'not_gcode';
    return reply.code(415).send(fail(code, REFUSALS[code]));
  }
  return sendFileError(reply, error);
}

/** A refused gcode of a session, as `sendGcodeError` would answer it. */
export function gcodeSessionError(refused: {
  refused: string;
  message: string;
}): UploadSessionError {
  const { refused: code, message } = refused;
  if (code in REFUSALS) return new UploadSessionError(415, code as GcodeRefusal, message);
  const storage = code as FileStorageError['code'];
  return new UploadSessionError(FILE_ERROR_STATUS[storage], storage, message);
}

/** The check of a gcode session's first bytes: 415 with why they are not plain gcode. */
export function gcodeHeadRefusal(
  head: Uint8Array,
): { status: number; code: GcodeRefusal; message: string } | null {
  const code = gcodeRefusal(head);
  return code === null ? null : { status: 415, code, message: REFUSALS[code] };
}

const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) =>
  Type.Union([schema, Type.Null()]);
const Uuid = Type.String({ format: 'uuid' });
const Feed = Type.Union([Type.Literal('tool'), Type.Literal('pause'), Type.Literal('unit')]);
const Reason = Type.Union(
  [
    Type.Literal('new_plate'),
    Type.Literal('profile_mismatch'),
    Type.Literal('changed_objects'),
    Type.Literal('changed_slots'),
    Type.Literal('unknown_slicer'),
  ],
  { description: 'Why it waits for a person.' },
);
const Mismatch = Type.Object(
  {
    slicedFor: Type.String(),
    sentThrough: Type.String(),
    takenFrom: Type.Optional(
      Type.String({ description: 'The printer the file was imported from.' }),
    ),
  },
  {
    description: 'The printer the file names and the profile it came through, when they disagree.',
  },
);

const AnalysisSchema = Type.Object(
  {
    slicer: Type.Object({
      family: Type.Union([Type.Literal('prusa'), Type.Literal('unknown')], {
        description: '`prusa` for OrcaSlicer, PrusaSlicer, SuperSlicer and Bambu Studio.',
      }),
      name: Nullable(Type.String()),
      version: Nullable(Type.String()),
    }),
    printTimeS: Nullable(Type.Integer()),
    printer: Type.Object({
      settingsId: Nullable(Type.String()),
      model: Nullable(Type.String()),
      variant: Nullable(Type.String()),
      nozzleDiametersMm: Type.Array(Type.Number()),
    }),
    slots: Type.Array(
      Type.Object({
        slot: Type.Integer(),
        profileName: Nullable(Type.String()),
        material: Nullable(Type.String()),
        grams: Nullable(Type.Number()),
        firstLayerBedC: Nullable(Type.Number()),
        nozzleC: Type.Optional(
          Nullable(
            Type.Number({
              description:
                'The nozzle temperature after the first layer, in °C; absent for files read before it was read.',
            }),
          ),
        ),
        feed: Feed,
      }),
    ),
    pauseChanges: Type.Array(
      Type.Object({
        toSlot: Nullable(Type.Integer()),
        share: Nullable(Type.Number()),
        position: Type.Optional(Nullable(Type.Number())),
      }),
    ),
    objects: Type.Array(
      Type.Object({
        name: Type.String(),
        outline: Nullable(Type.Array(Type.Tuple([Type.Number(), Type.Number()]))),
      }),
    ),
    idexMode: Nullable(Type.Union([Type.Literal('copy'), Type.Literal('mirror')])),
    repeats: RepeatsSchema,
    thumbnail: Nullable(
      Type.Object({
        width: Type.Integer(),
        height: Type.Integer(),
        mediaType: Type.Union([Type.Literal('image/png'), Type.Literal('image/jpeg')]),
      }),
    ),
  },
  { description: 'What reading the file found (M2b spec 2.2).' },
);

const ProposalSchema = Type.Object(
  {
    profileId: Nullable(Uuid),
    plateId: Nullable(Type.String({ format: 'uuid', description: 'Null proposes a new plate.' })),
    newPlateName: Type.String(),
    objectMap: Type.Array(
      Type.Object({
        object: Type.String(),
        partId: Nullable(Uuid),
        newPartName: Nullable(
          Type.String({
            description: 'The name of a new part; null with no part is "not a part".',
          }),
        ),
      }),
    ),
    mismatch: Nullable(Mismatch),
  },
  { description: 'The printer profile, plate and object map the manager proposes (M2b spec 2.3).' },
);

export const UploadSchema = Type.Object({
  id: Uuid,
  originalName: Type.String(),
  source: Type.Union([
    Type.Literal('browser'),
    Type.Literal('api'),
    Type.Literal('slicer'),
    Type.Literal('printer'),
  ]),
  sentBy: Nullable(Uuid),
  sentByName: Nullable(Type.String({ description: 'The username of the person who sent it.' })),
  slicerEndpointId: Nullable(Uuid),
  sourcePrinterId: Nullable(Uuid),
  sourcePath: Nullable(Type.String()),
  printRequested: Type.Boolean({
    description: 'Whether the slicer asked to print it ("Upload and print").',
  }),
  hasProject: Type.Boolean({
    description:
      'Whether a slicer project was added to it (`PUT /api/uploads/{id}/project`); confirming moves it to the version.',
  }),
  slicerPlate: Type.Union(
    [
      Type.Object({
        projectName: Type.String(),
        plateKey: Type.String({
          description:
            'The plate within the project: its name in the slicer, or its number as `#1`.',
        }),
        remember: Type.Boolean({
          description: 'Whether the send asked to link the slicer plate to the plate it goes to.',
        }),
        newPlateName: Nullable(Type.String({ description: 'The new plate the send asked for.' })),
        service: Type.Boolean({
          description: 'Whether the send asked for the new plate to be a service plate.',
        }),
      }),
      Type.Null(),
    ],
    {
      description:
        'The slicer plate a farm plugin sent the file from; null for a file sent otherwise.',
    },
  ),
  state: Type.Union([
    Type.Literal('waiting'),
    Type.Literal('confirmed'),
    Type.Literal('discarded'),
    Type.Literal('one_off'),
  ]),
  reasons: Type.Array(Reason),
  analysis: AnalysisSchema,
  proposal: ProposalSchema,
  versionId: Nullable(Uuid),
  createdAt: Type.String({ format: 'date-time' }),
  decidedAt: Nullable(Type.String({ format: 'date-time' })),
  thumbnailUrl: Nullable(
    Type.String({ description: 'Where its thumbnail is; null when it has none.' }),
  ),
});

const CandidatesSchema = Type.Object(
  {
    profiles: Type.Array(
      Type.Object({
        id: Uuid,
        name: Type.String(),
        modelName: Type.String(),
        nozzleDiameters: Type.Array(Type.Number()),
        nozzleType: Nullable(Type.String()),
      }),
    ),
    plates: Type.Array(
      Type.Object({
        id: Uuid,
        name: Type.String(),
        printerProfileId: Uuid,
        requiredTags: Type.Array(Type.String()),
        service: Type.Boolean({
          description: 'A service plate: its versions yield no parts, so every object is no part.',
        }),
        clearsItself: Type.Boolean({
          description: 'Whether its code takes the parts off the bed; see `Plate`.',
        }),
        current: Type.Union(
          [
            Type.Object({
              number: Type.Integer(),
              objects: Type.Array(Type.Object({ name: Type.String(), partId: Nullable(Uuid) })),
            }),
            Type.Null(),
          ],
          {
            description:
              'The version a re-slice is compared with: the current one, else the newest; null without versions.',
          },
        ),
        nextNumber: Type.Integer({
          description: 'The number the next version gets; deleted versions count.',
        }),
      }),
      { description: 'The active plates, each with its current version’s object map.' },
    ),
    parts: Type.Array(Type.Object({ id: Uuid, name: Type.String() }), {
      description: 'The active parts.',
    }),
    filamentProfiles: Type.Array(
      Type.Object({
        id: Uuid,
        name: Type.String(),
        printerProfileId: Uuid,
        material: Type.String(),
      }),
    ),
  },
  { description: 'What the dialog offers: printer profiles, plates, parts and filament profiles.' },
);

const UploadDetail = Type.Intersect([
  UploadSchema,
  Type.Object({
    candidates: CandidatesSchema,
    slicerLink: Type.Union(
      [Type.Object({ id: Uuid, plateId: Uuid, plateName: Type.String() }), Type.Null()],
      {
        description:
          'The link of the slicer plate the file came from, for the profile it was sent through; null when it has none.',
      },
    ),
    partSuggestionsBy: Type.Union([Type.String(), Type.Null()], {
      description:
        'The name of the AI connection that `POST /api/uploads/{id}/part-suggestions` asks; null while the farm uses none for it.',
    }),
  }),
]);

const VersionWithPlate = Type.Intersect([
  VersionSchema,
  Type.Object({ plateId: Uuid, plateName: Type.String() }),
]);

export const ReceiveResultSchema = Type.Union(
  [
    Type.Object({ kind: Type.Literal('waiting'), upload: UploadSchema }),
    Type.Object({ kind: Type.Literal('one_off'), upload: UploadSchema }),
    Type.Object({
      kind: Type.Literal('version_added'),
      version: VersionSchema,
      plateName: Type.String(),
    }),
    Type.Object({
      kind: Type.Literal('already'),
      plateName: Type.String(),
      versionNumber: Type.Integer(),
    }),
  ],
  {
    description:
      '`waiting`: the upload waits for a person; `one_off`: it was kept as a one-off file; `version_added`: it became the next version by itself; `already`: it is byte for byte that version’s file, and nothing was made.',
  },
);

const ProductLine = Type.Object({
  part: Type.Union([
    Type.Object({ id: Uuid }),
    Type.Object({ newPart: Type.String({ minLength: 1, maxLength: 200 }) }),
  ]),
  quantity: Type.Integer({ minimum: 1, maximum: 10_000, description: 'How many go in one kit.' }),
});

const ConfirmBody = Type.Object({
  profileId: Uuid,
  rememberSlicerPlate: Type.Optional(
    Type.Boolean({
      description:
        'For an upload sent from a slicer plate: link that slicer plate to the plate the file goes to, or move its link there. A slicer plate remembered as a one-off choice becomes a link to the plate.',
    }),
  ),
  service: Type.Optional(
    Type.Boolean({
      description:
        'Make the new plate a service plate (plain printing 9): every object is `partId` null, with no `roles` and no `products`. Only with a new plate.',
    }),
  ),
  plate: Type.Union([
    Type.Object({ id: Uuid }),
    Type.Object({
      name: Type.String({ minLength: 1, maxLength: 200 }),
      requiredTags: Type.Array(Type.String({ maxLength: 60 }), { maxItems: 20 }),
    }),
  ]),
  clearsItself: Type.Optional(
    Type.Boolean({
      description:
        'Whether the code of the plate takes the parts off the bed, for a file with `repeats`; left out, a plate that exists keeps what it says and a new one says no.',
    }),
  ),
  objects: Type.Array(
    Type.Union([
      Type.Object({
        object: Type.String(),
        partId: Nullable(Uuid),
        count: Type.Optional(Type.Integer({ minimum: 1, maximum: 1000 })),
      }),
      Type.Object({
        object: Type.String(),
        newPart: Type.Object({ name: Type.String({ minLength: 1, maxLength: 200 }) }),
        count: Type.Optional(Type.Integer({ minimum: 1, maximum: 1000 })),
      }),
    ]),
    {
      maxItems: 1000,
      description:
        'One entry per object of the file, in file order: a part, a new part or `partId` null for "not a part". For a file without objects, the parts it prints with `count` each.',
    },
  ),
  products: Type.Optional(
    Type.Array(
      Type.Object({
        product: Type.Union([
          Type.Object({ id: Uuid }),
          Type.Object({ name: Type.String({ minLength: 1, maxLength: 200 }) }),
        ]),
        lines: Type.Array(ProductLine, { maxItems: 1000 }),
      }),
      {
        maxItems: 100,
        description:
          'Products that take the parts, made or extended in the same transaction as the plate: a new product by `name`, or lines added to the product `id`, where a part already on it keeps its line. A new part is named by its `newPart` name. Needs `catalog.manage`.',
      },
    ),
  ),
  roles: Type.Optional(
    Type.Array(
      Type.Union([
        Type.Object({ partId: Uuid, roleId: Uuid, slot: Type.Integer({ minimum: 0 }) }),
        Type.Object({ newPart: Type.String({ minLength: 1 }), slot: Type.Integer({ minimum: 0 }) }),
      ]),
      {
        description:
          'Which slot prints each colour of each part; a new part, which has one colour, is named by its `newPart` name. Left out, the map fills itself or copies the newest version’s.',
      },
    ),
  ),
  slots: Type.Array(
    Type.Object({
      slot: Type.Integer({ minimum: 0 }),
      filamentProfileId: Uuid,
      grams: Type.Number({ minimum: 0 }),
      feed: Feed,
    }),
    { maxItems: 16 },
  ),
  durationS: Nullable(Type.Integer({ minimum: 0 })),
  bedTempC: Nullable(Type.Integer({ minimum: 0, maximum: 200 })),
});

const OneOffFileSchema = Type.Object(
  {
    id: Uuid,
    originalName: Type.String(),
    thumbnailUrl: Nullable(
      Type.String({ description: 'Where its thumbnail is; null when it has none.' }),
    ),
    sentBy: Nullable(Uuid),
    sentByName: Nullable(Type.String({ description: 'The username of the person who sent it.' })),
    source: Type.Union([
      Type.Literal('browser'),
      Type.Literal('api'),
      Type.Literal('slicer'),
      Type.Literal('printer'),
    ]),
    profile: Nullable(
      Type.Object(
        { id: Uuid, name: Type.String() },
        {
          description: 'The printer profile the file came for; null when the farm could not tell.',
        },
      ),
    ),
    createdAt: Type.String({ format: 'date-time' }),
    openRun: Nullable(
      Type.Object(
        {
          id: Uuid,
          printerId: Nullable(Uuid),
          printerName: Type.String(),
          state: Type.String({ description: 'The run’s state, such as `printing` or `paused`.' }),
          startedAt: Type.String({ format: 'date-time' }),
        },
        {
          description:
            'The run that has not ended. Its progress is live printer data: read it from the printer’s state by `printerId`.',
        },
      ),
    ),
    slicer: Nullable(
      Type.String({
        description:
          'The slicer that made the file, as the farm read it, such as `OrcaSlicer`; null when the file does not say.',
      }),
    ),
    runCount: Type.Integer({ description: 'Every run of the file, open or ended.' }),
    printedCount: Type.Integer({
      description: 'The runs that ended complete; a cancelled or failed run is not counted.',
    }),
    lastPrinted: Nullable(
      Type.Object(
        { endedAt: Type.String({ format: 'date-time' }), printerName: Type.String() },
        { description: 'The complete run that ended last.' },
      ),
    ),
    lastRun: Nullable(
      Type.Object(
        { endedAt: Type.String({ format: 'date-time' }), printerName: Type.String() },
        { description: 'The ended run that ended last.' },
      ),
    ),
    cannotStart: Nullable(
      Type.Union([Type.Literal('other_profile'), Type.Literal('one_off_pause_change')], {
        description:
          'Why the file starts on no printer, whichever the printer: `other_profile` when the farm could not match the profile the file was sliced for to the one it came for, `one_off_pause_change` when it needs filament changes at a pause. Null when it can start.',
      }),
    ),
    removeAt: Nullable(
      Type.String({
        format: 'date-time',
        description:
          'When the farm removes the file (`oneOffKeepDays`); null when it keeps it until deleted or while a run is open.',
      }),
    ),
  },
  { description: 'A one-off file with what its runs say (plain printing 4.1).' },
);

/** A one-off file as the list shows it. */
export function oneOffFileOut(
  item: OneOffUpload,
  names: ReadonlyMap<string, string>,
  profiles: ReadonlyMap<string, string>,
  keepDays: number,
): Static<typeof OneOffFileSchema> {
  const { upload } = item;
  const profileId = upload.proposal.profileId;
  const removeAt = oneOffRemoveAt({
    keepDays,
    arrivedAt: upload.createdAt,
    lastRunEndedAt: item.lastRun?.endedAt ?? null,
    openRun: item.openRun !== null,
  });
  return {
    id: upload.id,
    originalName: upload.originalName,
    thumbnailUrl: upload.thumbnailSha256 === null ? null : `/api/uploads/${upload.id}/thumbnail`,
    sentBy: upload.sentBy,
    sentByName: upload.sentBy === null ? null : (names.get(upload.sentBy) ?? null),
    source: upload.source,
    profile: profileId === null ? null : { id: profileId, name: profiles.get(profileId) ?? '' },
    createdAt: upload.createdAt.toISOString(),
    openRun:
      item.openRun === null
        ? null
        : { ...item.openRun, startedAt: item.openRun.startedAt.toISOString() },
    slicer: upload.analysis.slicer.name,
    runCount: item.runCount,
    printedCount: item.printedCount,
    lastPrinted:
      item.lastPrinted === null
        ? null
        : {
            endedAt: item.lastPrinted.endedAt.toISOString(),
            printerName: item.lastPrinted.printerName,
          },
    lastRun:
      item.lastRun === null
        ? null
        : { endedAt: item.lastRun.endedAt.toISOString(), printerName: item.lastRun.printerName },
    cannotStart: oneOffStartBlock({
      profileId,
      mismatch: upload.proposal.mismatch,
      pauseChanges: upload.analysis.pauseChanges,
    }),
    removeAt: removeAt?.toISOString() ?? null,
  };
}

interface UploadRouteDeps {
  uploadService: UploadService;
  uploadSessions: UploadSessions;
  uploads: PlateUploadRepository;
  fillBeds: Pick<FillBedRepository, 'aliases'>;
  plateFiles: PlateFileRepository;
  plates: PlateRepository;
  parts: PartRepository;
  colours: ColourRepository;
  models: PrinterModelRepository;
  accounts: AccountRepository;
  files: FileStore;
  settings: SettingsRepository;
  slicerLinks: Pick<SlicerPlateLinkRepository, 'find'>;
  /** The name of the AI connection that serves part suggestions, or null. */
  servingPartAi: () => Promise<string | null>;
}

/** An upload as the API shows it. */
export function uploadOut(upload: PlateUpload, names: ReadonlyMap<string, string>) {
  return {
    id: upload.id,
    originalName: upload.originalName,
    source: upload.source,
    sentBy: upload.sentBy,
    sentByName: upload.sentBy === null ? null : (names.get(upload.sentBy) ?? null),
    slicerEndpointId: upload.slicerEndpointId,
    sourcePrinterId: upload.sourcePrinterId,
    sourcePath: upload.sourcePath,
    printRequested: upload.printRequested,
    hasProject: upload.projectSha256 !== null,
    slicerPlate:
      upload.slicerPlate === null
        ? null
        : { ...upload.slicerPlate, service: upload.slicerPlate.service === true },
    state: upload.state,
    reasons: upload.reasons,
    analysis: { ...upload.analysis, repeats: repeatsOut(upload.analysis.repeat) },
    proposal: upload.proposal,
    versionId: upload.versionId,
    createdAt: upload.createdAt.toISOString(),
    decidedAt: upload.decidedAt?.toISOString() ?? null,
    thumbnailUrl: upload.thumbnailSha256 === null ? null : `/api/uploads/${upload.id}/thumbnail`,
  };
}

/** The result of a received file as the API shows it. */
export function resultOut(result: ReceiveResult, names: ReadonlyMap<string, string>) {
  switch (result.kind) {
    case 'waiting':
      return { kind: result.kind, upload: uploadOut(result.upload, names) };
    case 'version_added':
      return {
        kind: result.kind,
        version: versionOut(result.version),
        plateName: result.plateName,
      };
    case 'already':
      return result;
    case 'one_off':
      return { kind: result.kind, upload: uploadOut(result.upload, names) };
  }
}

/** Usernames by id, to say who sent an upload. */
export async function usernames(accounts: AccountRepository): Promise<Map<string, string>> {
  return new Map((await accounts.listUsers()).map((user) => [user.id, user.username]));
}

const UploadNotFound = fail('upload_not_found', 'No such upload');

/**
 * Uploads of gcode files (M2b spec 2.1, 2.4): sending one from the browser or the API, reading the
 * ones that wait with what the manager read and proposes, and confirming each into a plate version
 * or discarding it.
 */
export function uploadRoutes(app: FastifyInstance, deps: UploadRouteDeps): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['uploads'];

  /** Answers a failed confirmation or discard with its code. */
  function decisionError(reply: FastifyReply, error: unknown): FastifyReply {
    if (error instanceof UploadNotFoundError) return reply.code(404).send(UploadNotFound);
    if (error instanceof UploadStateError) {
      return reply.code(409).send(fail('upload_decided', `The upload is ${error.state} already`));
    }
    if (error instanceof UploadInputError)
      return reply.code(400).send(fail(error.code, error.message));
    if (error instanceof CatalogRuleError) {
      return sendCatalogRuleError(reply, error, { notFound: 'plate_not_found' });
    }
    throw error;
  }

  api.post(
    '/api/uploads',
    {
      config: { permission: 'files.upload' },
      schema: {
        tags,
        description:
          'Uploads a gcode file: the raw bytes (`text/x-gcode` or `application/octet-stream`, with the file name in `name`) or a multipart form whose first file is the gcode. The manager reads it and answers what became of it: it waits for a person (`waiting`), it is byte for byte the newest version’s file already (`already`), or, from a slicer endpoint only, it became the next version. A browser sends `source=browser` and opens the dialog at once; anything else is `api`. 413 `file_too_large` for a file over the farm’s `gcodeMaxMiB`, before the body is read when its length is sent; 415 `binary_gcode`, `three_mf` or `not_gcode` for a file that is not plain gcode.',
        querystring: Type.Object({
          source: Type.Optional(Type.Union([Type.Literal('api'), Type.Literal('browser')])),
          name: Type.Optional(
            Type.String({
              maxLength: 255,
              description: 'The file name of a raw body; a form gives its own.',
            }),
          ),
        }),
        body: {
          content: Object.fromEntries([
            ...GCODE_MEDIA_TYPES.map((type) => [
              type,
              { schema: { description: 'The gcode bytes.' } },
            ]),
            [
              'multipart/form-data',
              { schema: { description: 'A form whose first file is the gcode.' } },
            ],
          ]),
        },
        response: {
          201: Type.Object({ result: ReceiveResultSchema }),
          400: ErrorBody,
          413: ErrorBody,
          415: ErrorBody,
          507: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const { received, error, refusal } = await receiveGcode(request, deps);
      if (received === null || error !== null) {
        if (error === null) throw new Error('A refused upload without an error');
        return sendGcodeError(reply, error, refusal);
      }
      const name = received.name ?? request.query.name ?? 'upload.gcode';
      const result = await deps.uploadService.receive(received.file, {
        name,
        source: request.query.source ?? 'api',
        by: request.principal?.userId ?? null,
        endpoint: null,
      });
      return reply
        .code(201)
        .send({ result: resultOut(result, await usernames(deps.accounts)) as never });
    },
  );

  api.post(
    '/api/uploads/sessions',
    {
      config: { permission: 'files.upload' },
      schema: {
        tags,
        description:
          'Opens an upload session for a gcode file too large for one request, such as behind a proxy that limits a request body (upload sessions design). Send the parts to `PATCH /api/upload-sessions/{id}`, then `POST /api/upload-sessions/{id}/finish`; the session’s `result` is then what `POST /api/uploads` answers. 413 `file_too_large` for a size over the farm’s `gcodeMaxMiB`, 507 `storage_full` when the disk has no room for it; a head that is not plain gcode ends the session with 415 as soon as it arrives.',
        body: Type.Object({
          name: Type.String({ minLength: 1, maxLength: 255 }),
          sizeBytes: Type.Integer({ minimum: 1 }),
          source: Type.Optional(
            Type.Union([Type.Literal('browser'), Type.Literal('api')], {
              description: 'As `source` of `POST /api/uploads`.',
            }),
          ),
        }),
        response: { 201: UploadSessionSchema, 413: ErrorBody, 507: ErrorBody },
      },
    },
    async (request, reply) => {
      const { name, sizeBytes } = request.body;
      const source = request.body.source ?? 'api';
      const by = request.principal?.userId;
      if (by === undefined) throw new Error('An upload session without a signed-in caller');
      const maxBytes = effectiveSettings(await deps.settings.farm(), {}).gcodeMaxMiB * MIB;
      if (sizeBytes > maxBytes) {
        return reply
          .code(413)
          .send(fail('file_too_large', `The file is larger than ${maxBytes} bytes`));
      }
      try {
        const opened = await deps.uploadSessions.open({
          owner: by,
          permission: 'files.upload',
          name,
          sizeBytes,
          head: { bytes: GCODE_KIND.headBytes, check: gcodeHeadRefusal },
          finish: async (bytes) => {
            const stored = await storeGcode(deps, bytes);
            if ('refused' in stored) throw gcodeSessionError(stored);
            const result = await deps.uploadService.receive(stored.file, {
              name,
              source,
              by,
              endpoint: null,
            });
            return { result: resultOut(result, await usernames(deps.accounts)) };
          },
        });
        return reply.code(201).send(sessionOut(opened));
      } catch (error) {
        if (error instanceof FileStorageError) return sendFileError(reply, error);
        return sendSessionError(reply, error);
      }
    },
  );

  api.get(
    '/api/uploads',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags,
        description: 'Uploads, newest first; `state=waiting` gives the files that need attention.',
        querystring: Type.Object({
          state: Type.Optional(
            Type.Union([
              Type.Literal('waiting'),
              Type.Literal('confirmed'),
              Type.Literal('discarded'),
            ]),
          ),
        }),
        response: { 200: Type.Array(UploadSchema) },
      },
    },
    async (request) => {
      const { state } = request.query;
      const names = await usernames(deps.accounts);
      return (await deps.uploads.list(state === undefined ? {} : { state })).map((upload) =>
        uploadOut(upload, names),
      );
    },
  );

  api.get(
    '/api/uploads/:id',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags,
        description:
          'One upload with what the manager read and proposes, and what the dialog offers to link it: the printer profiles, the active plates with their current version’s object map, the active parts and the filament profiles.',
        params: IdParams,
        response: { 200: UploadDetail, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const upload = await deps.uploads.get(request.params.id);
      if (upload === null) return reply.code(404).send(UploadNotFound);
      const [models, profiles, matching, filamentProfiles, nextNumbers] = await Promise.all([
        deps.models.listModels(),
        deps.models.listProfiles(),
        readPlateMatching(deps),
        deps.colours.listProfiles(),
        deps.plates.nextNumbers(),
      ]);
      const { parts } = matching;
      const plates = matching.plates.filter((plate) => !plate.archived);
      const modelNames = new Map(models.map((model) => [model.id, model.name]));
      const candidates = {
        profiles: profiles.map((profile) => ({
          id: profile.id,
          name: profile.name,
          modelName: modelNames.get(profile.modelId) ?? '',
          nozzleDiameters: profile.nozzleDiameters,
          nozzleType: profile.nozzleType,
        })),
        plates: plates.map((plate) => {
          const compared = matching.compared(plate);
          return {
            id: plate.id,
            name: plate.name,
            printerProfileId: plate.printerProfileId,
            requiredTags: plate.requiredTags,
            service: plate.service,
            clearsItself: plate.clearsItself,
            nextNumber: nextNumbers.get(plate.id) ?? 1,
            current:
              compared === null
                ? null
                : { number: compared.number, objects: [...matching.candidate(plate).objects] },
          };
        }),
        parts: parts.map((part) => ({ id: part.id, name: part.name })),
        filamentProfiles: filamentProfiles.map((profile) => ({
          id: profile.id,
          name: profile.name,
          printerProfileId: profile.printerProfileId,
          material: profile.material,
        })),
      };
      const link =
        upload.slicerPlate === null || upload.proposal.profileId === null
          ? null
          : await deps.slicerLinks.find({
              printerProfileId: upload.proposal.profileId,
              projectName: upload.slicerPlate.projectName,
              plateKey: upload.slicerPlate.plateKey,
            });
      const undecided = upload.state === 'waiting' || upload.state === 'one_off';
      const proposal = undecided
        ? {
            ...upload.proposal,
            objectMap: knownSince(upload.proposal.objectMap, matching),
          }
        : upload.proposal;
      return {
        ...uploadOut({ ...upload, proposal }, await usernames(deps.accounts)),
        candidates,
        slicerLink:
          link === null ? null : { id: link.id, plateId: link.plateId, plateName: link.plateName },
        partSuggestionsBy: await deps.servingPartAi(),
      };
    },
  );

  api.get(
    '/api/uploads/:id/thumbnail',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags,
        description:
          'The thumbnail of an upload’s file; 404 `thumbnail_not_found` when it has none.',
        params: IdParams,
        response: { 404: ErrorBody, 410: ErrorBody },
      },
    },
    async (request, reply) => {
      const upload = await deps.uploads.get(request.params.id);
      if (upload === null) return reply.code(404).send(UploadNotFound);
      const file =
        upload.thumbnailSha256 === null ? null : await deps.files.stat(upload.thumbnailSha256);
      if (file === null) {
        return reply.code(404).send(fail('thumbnail_not_found', 'The file has no thumbnail'));
      }
      return sendStored(request, reply, deps.files, file);
    },
  );

  api.post(
    '/api/uploads/:id/confirm',
    {
      config: { permission: 'files.confirm' },
      schema: {
        tags,
        description:
          'Links a waiting or one-off upload to a plate: the next version of an existing plate of the profile, or the first version of a new plate (M2b spec 2.4), which `service` makes a service plate. New parts are made, each slot takes a filament profile of the printer profile, the role map fills itself where it can, and parts without a picture take the file’s thumbnail. The runs of a one-off file and its copies on printers become the version’s; no parts land for them (plain printing 8.2). 409 `upload_decided` for an upload confirmed or discarded already; 400 `invalid_object_map` when the objects are not the file’s, `service_yields` for a service plate with a part, a colour map or a product, `service_needs_new_plate` for `service` with an existing plate, `foreign_profile` for a filament profile of another printer profile, and the plate and product rules’ codes. 403 `missing_permission` without `catalog.manage` for `products` and for `clearsItself` that changes an existing plate.',
        params: IdParams,
        body: ConfirmBody,
        response: {
          201: VersionWithPlate,
          400: ErrorBody,
          403: ErrorBody,
          404: ErrorBody,
          409: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const { plate: chosen, clearsItself, products = [] } = request.body;
      const existing = 'id' in chosen ? await deps.plates.get(chosen.id) : null;
      const changesPlate =
        existing !== null && clearsItself !== undefined && clearsItself !== existing.clearsItself;
      const manages = request.principal?.permissions.has('catalog.manage') === true;
      if ((products.length > 0 || changesPlate) && !manages) {
        return reply
          .code(403)
          .send(fail('missing_permission', 'Missing permission catalog.manage'));
      }
      try {
        const version = await deps.uploadService.confirm(
          request.params.id,
          request.body,
          request.principal?.userId ?? null,
        );
        const plate = (await deps.plates.version(version.id))?.plateId ?? '';
        const plateName = (await deps.plates.get(plate))?.name ?? '';
        return reply.code(201).send({ ...versionOut(version), plateId: plate, plateName });
      } catch (error) {
        return decisionError(reply, error);
      }
    },
  );

  api.post(
    '/api/uploads/:id/one-off',
    {
      config: { permission: 'files.confirm' },
      schema: {
        tags,
        description:
          'Makes a waiting upload one-off (plain printing 2.1): it keeps its file, picture and reading, makes no plate version and yields no parts, and prints from the list of one-off files. When the farm keeps the same bytes as a one-off file for the same printer profile already, this upload is discarded and the kept file is answered, so a file printed once again stays one file with all its runs. 409 `upload_decided` for an upload that is not waiting, 404 `upload_not_found`.',
        params: IdParams,
        response: { 200: UploadSchema, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        const upload = await deps.uploadService.makeOneOff(
          request.params.id,
          request.principal?.userId ?? null,
        );
        return uploadOut(upload, await usernames(deps.accounts));
      } catch (error) {
        return decisionError(reply, error);
      }
    },
  );

  api.get(
    '/api/one-off-files',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags,
        description:
          'One-off files, newest first, all of them: each with who sent it, from where, for which printer profile, its open run, how many runs it had, its last ended run, why it starts on no printer (`cannotStart`) and, with `oneOffKeepDays`, when it goes (`removeAt`).',
        response: { 200: Type.Array(OneOffFileSchema) },
      },
    },
    async () => {
      const [items, names, profiles, settings] = await Promise.all([
        deps.uploads.listOneOff(),
        usernames(deps.accounts),
        deps.models.listProfiles(),
        deps.settings.farm(),
      ]);
      const profileNames = new Map(profiles.map((profile) => [profile.id, profile.name]));
      const { oneOffKeepDays } = effectiveSettings(settings, {});
      return items.map((item) => oneOffFileOut(item, names, profileNames, oneOffKeepDays));
    },
  );

  api.post(
    '/api/uploads/:id/discard',
    {
      config: { permission: 'files.confirm' },
      schema: {
        tags,
        description:
          'Discards a waiting or one-off upload; its file is deleted once nothing else uses it, and the runs of a one-off file keep their path, name and link to it. 409 `upload_decided` for one decided already.',
        params: IdParams,
        response: { 204: Type.Null(), 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        await deps.uploadService.discard(request.params.id, request.principal?.userId ?? null);
        return reply.code(204).send(null);
      } catch (error) {
        return decisionError(reply, error);
      }
    },
  );

  api.post(
    '/api/plates/:id/versions-seen',
    {
      config: { permission: 'files.confirm' },
      schema: {
        tags,
        description:
          'Says that the caller looked at the plate’s versions: the `plate_version_added` ' +
          'notifications of the plate close with `version_seen`. 404 `plate_not_found` for an ' +
          'unknown plate.',
        params: IdParams,
        response: { 204: Type.Null(), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if ((await deps.plates.get(request.params.id)) === null) {
        return reply.code(404).send(fail('plate_not_found', 'No such plate'));
      }
      await deps.uploadService.versionsSeen(request.params.id);
      return reply.code(204).send(null);
    },
  );
}
