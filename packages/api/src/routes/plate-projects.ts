import type { Readable } from 'node:stream';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  FileStorageError,
  type PlateRepository,
  type PlateUploadRepository,
  PROJECT_KIND,
  type StoredFile,
  UploadNotFoundError,
  UploadStateError,
} from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import Type, { type Static } from 'typebox';
import { fail } from '../errors.ts';
import { FILE_ERROR_STATUS, receiveUpload, sendFileError, sendStored } from '../files.ts';
import {
  type AttachResult,
  type ProjectCheck,
  ProjectRefusedError,
  type ProjectService,
} from '../projects.ts';
import { ErrorBody, IdParams } from '../schemas.ts';
import { UploadSessionError, type UploadSessions } from '../upload-sessions.ts';
import { sendSessionError, sessionOut, UploadSessionSchema } from './upload-sessions.ts';

/** The media types a raw project body may say, besides `application/octet-stream`. */
export const PROJECT_MEDIA_TYPES = ['model/3mf'] as const;

const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) =>
  Type.Union([schema, Type.Null()]);

const Difference = Type.Object({
  key: Type.String(),
  project: Type.String({ description: 'The value in the project.' }),
  file: Type.String({ description: 'The value in the version’s file.' }),
});

export const ProjectCheckSchema = Type.Object(
  {
    state: Type.Union(
      [
        Type.Literal('matched'),
        Type.Literal('picked'),
        Type.Literal('none'),
        Type.Literal('pick'),
        Type.Literal('unchecked'),
      ],
      {
        description:
          '`matched`: a plate of the project has the file’s objects and copies; `picked`: the caller named the plate; `none`: no plate has them; `pick`: the file names no objects and the project has several plates, so a person picks one; `unchecked`: a layout the farm does not read yet, such as a PrusaSlicer project, kept as it is.',
      },
    ),
    plate: Nullable(Type.Integer({ description: 'The plate of the project, from 1.' })),
    plates: Type.Array(
      Type.Object({
        index: Type.Integer(),
        objects: Type.Array(Type.Object({ name: Type.String(), copies: Type.Integer() })),
      }),
      { description: 'Every plate of the project with its objects, for a person to pick one.' },
    ),
    differences: Type.Array(Difference, {
      description: 'Global settings whose value in the project is not the value in the file.',
    }),
    slicer: Type.Object({ name: Nullable(Type.String()), version: Nullable(Type.String()) }),
    mismatch: Type.Boolean({ description: 'Whether attaching needs `accept=mismatch`.' }),
  },
  { description: 'What attaching the project would give (plate version project design).' },
);

const Attached = Type.Object({ state: Type.Literal('attached'), check: ProjectCheckSchema });
const Mismatch = Type.Object({
  error: Type.String(),
  code: Type.Literal('project_mismatch'),
  check: ProjectCheckSchema,
});

const AttachQuery = Type.Object({
  accept: Type.Optional(
    Type.Literal('mismatch', {
      description: 'Attach it even when no plate matched or settings differ.',
    }),
  ),
  plate: Type.Optional(
    Type.Integer({
      minimum: 1,
      description:
        'The plate of the project the file was sliced from, when the file names no objects.',
    }),
  ),
});

const SessionBody = Type.Object({
  name: Type.String({ minLength: 1, maxLength: 255 }),
  sizeBytes: Type.Integer({ minimum: 1 }),
  accept: Type.Optional(Type.Literal('mismatch')),
  plate: Type.Optional(Type.Integer({ minimum: 1 })),
});

const ProjectBody = {
  content: {
    'model/3mf': { schema: { description: 'The 3MF bytes.' } },
    'application/octet-stream': { schema: { description: 'The 3MF bytes.' } },
    'multipart/form-data': { schema: { description: 'A form whose first file is the 3MF.' } },
  },
};

const VersionNotFound = fail('version_not_found', 'No such plate version');
const UploadNotFound = fail('upload_not_found', 'No such upload');
const ProjectNotFound = fail('project_not_found', 'There is no slicer project');
const BedNotFound = fail('fill_bed_not_found', 'No such filled bed');
const BedsMismatch = fail(
  'project_mismatch',
  'The plates of the project do not hold what these beds hold',
);

const BED_IDS =
  'The beds of the project in the order of its plates, by the ids `POST /api/plates/fill` gave them.';
const BedIds = Type.Array(Type.String({ format: 'uuid' }), {
  minItems: 1,
  maxItems: 50,
  uniqueItems: true,
  description: BED_IDS,
});
const BedsKept = Type.Object({
  plateIds: Type.Array(Type.String({ format: 'uuid' }), {
    description:
      'The plates that have the project now: those that wait for a file. A plate with a version has its own.',
  }),
});

const FilledBedSchema = Type.Object({
  fileName: Type.String({ description: 'The project’s file name without `.3mf`.' }),
  count: Type.Integer({ description: 'How many sets are on the bed.' }),
  objects: Type.Array(
    Type.Object({
      name: Type.String({ description: 'The object as the project names it.' }),
      count: Type.Integer({ description: 'How many of it are in one set.' }),
      partId: Nullable(
        Type.String({
          format: 'uuid',
          description: 'The part it prints; null for “not a part” or when the farm cannot tell.',
        }),
      ),
    }),
    { description: 'The objects of one set.' },
  ),
  source: Nullable(
    Type.Object(
      { plateId: Type.String({ format: 'uuid' }), plateName: Type.String() },
      { description: 'The plate its parts were taken from; null once that version is gone.' },
    ),
  ),
  project: Nullable(
    Type.Object(
      {
        plate: Type.Integer({ description: 'Which plate of the project the bed is, from 1.' }),
        plates: Type.Integer({ description: 'How many plates the project has.' }),
        sizeBytes: Type.Integer(),
      },
      {
        description:
          'The project at `GET /api/plates/{id}/project`; null when the farm has none, as for a bed laid out before it kept them.',
      },
    ),
  ),
});

interface PlateProjectDeps {
  plates: PlateRepository;
  uploads: PlateUploadRepository;
  projects: ProjectService;
  uploadSessions: UploadSessions;
}

const ZIP = [0x50, 0x4b, 0x03, 0x04];

function attachOptions(request: FastifyRequest, query: { accept?: 'mismatch'; plate?: number }) {
  return {
    accept: query.accept === 'mismatch',
    ...(query.plate === undefined ? {} : { plate: query.plate }),
    by: request.principal?.userId ?? null,
  };
}

function mismatchBody(check: ProjectCheck) {
  return {
    error: 'The project does not fit the version; send accept=mismatch to attach it anyway',
    code: 'project_mismatch' as const,
    check,
  };
}

/** The answer to a session's finish, as `PUT` answers the same file. */
async function sessionResult(attached: Promise<AttachResult>) {
  const { kind, check } = await attached;
  return { state: kind, check };
}

/** A refused project as a session error. */
function sessionError(error: unknown): unknown {
  if (error instanceof ProjectRefusedError) {
    return new UploadSessionError(415, error.code, error.message);
  }
  if (error instanceof FileStorageError) {
    return new UploadSessionError(FILE_ERROR_STATUS[error.code], error.code, error.message);
  }
  return error;
}

/**
 * The slicer project of a plate version and of a waiting upload (plate version project design,
 * "API"): check it, attach it, download it, remove it, and send a large one in parts.
 */
export function plateProjectRoutes(app: FastifyInstance, deps: PlateProjectDeps): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['plates'];

  /** Stores the request's 3MF, or answers why not; null once answered. */
  async function receive(request: FastifyRequest, reply: FastifyReply): Promise<StoredFile | null> {
    try {
      return await receiveUpload(request, deps.projects.files, PROJECT_KIND, {
        maxBytes: await deps.projects.maxBytes(),
      });
    } catch (error) {
      if (error instanceof FileStorageError) {
        if (error.code === 'file_type_not_allowed') {
          reply.code(415).send(fail('not_3mf', 'This is not a 3MF project'));
        } else sendFileError(reply, error);
        return null;
      }
      throw error;
    }
  }

  /** Answers a refused project or a decided upload; rethrows anything else. */
  function refusal(reply: FastifyReply, error: unknown): FastifyReply {
    if (error instanceof ProjectRefusedError) {
      return reply.code(415).send(fail(error.code, error.message));
    }
    if (error instanceof FileStorageError) return sendFileError(reply, error);
    if (error instanceof UploadNotFoundError) return reply.code(404).send(UploadNotFound);
    if (error instanceof UploadStateError) {
      return reply.code(409).send(fail('upload_decided', `The upload is ${error.state} already`));
    }
    throw error;
  }

  /** Whether the caller may give the version or upload a project: replacing needs `files.confirm`. */
  function mayReplace(request: FastifyRequest, has: boolean): boolean {
    return !has || request.principal?.permissions.has('files.confirm') === true;
  }

  const ReplaceRefused = fail(
    'missing_permission',
    'Replacing a slicer project needs the files.confirm permission',
  );

  const waitingUpload = (id: string) => deps.uploads.get(id);

  api.post(
    '/api/plate-versions/:id/project/check',
    {
      config: { permission: 'files.upload' },
      schema: {
        tags,
        description:
          'Checks a slicer project 3MF against a plate version without attaching it: which plate of the project the version was sliced from, which global settings differ, and whether attaching needs `accept=mismatch`. The bytes are not kept. 415 `not_3mf`, `sliced_file`, `too_many_entries` or `entry_too_large` for a file that is no project the farm keeps; 413 `file_too_large` over the farm’s `projectMaxMiB`.',
        params: IdParams,
        querystring: Type.Object({ plate: AttachQuery.properties.plate }),
        body: ProjectBody,
        response: {
          200: ProjectCheckSchema,
          404: ErrorBody,
          413: ErrorBody,
          415: ErrorBody,
          507: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const version = await deps.plates.version(request.params.id);
      if (version === null) return reply.code(404).send(VersionNotFound);
      const file = await receive(request, reply);
      if (file === null) return reply;
      try {
        const target = await deps.projects.versionTarget(version.id);
        return await deps.projects.check(file, target, request.query.plate);
      } catch (error) {
        return refusal(reply, error);
      }
    },
  );

  api.put(
    '/api/plate-versions/:id/project',
    {
      config: { permission: 'files.upload' },
      schema: {
        tags,
        description:
          'Attaches a slicer project 3MF to a plate version, replacing the one it has; replacing needs `files.confirm` (403 `missing_permission`). 409 `project_mismatch` with the `check` when no plate matched, a plate must be picked or settings differ, unless `accept=mismatch`. The refusals of the check apply. A file too large for one request goes through `POST /api/plate-versions/{id}/project/sessions`.',
        params: IdParams,
        querystring: AttachQuery,
        body: ProjectBody,
        response: {
          200: Attached,
          403: ErrorBody,
          404: ErrorBody,
          409: Mismatch,
          413: ErrorBody,
          415: ErrorBody,
          507: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const version = await deps.plates.version(request.params.id);
      if (version === null) return reply.code(404).send(VersionNotFound);
      const has = (await deps.projects.project(version.id)) !== null;
      if (!mayReplace(request, has)) return reply.code(403).send(ReplaceRefused);
      const file = await receive(request, reply);
      if (file === null) return reply;
      try {
        const result = await deps.projects.attachToVersion(
          version.id,
          file,
          attachOptions(request, request.query),
        );
        if (result.kind === 'mismatch') return reply.code(409).send(mismatchBody(result.check));
        return { state: 'attached' as const, check: result.check };
      } catch (error) {
        return refusal(reply, error);
      }
    },
  );

  api.post(
    '/api/plate-versions/:id/project/sessions',
    {
      config: { permission: 'files.upload' },
      schema: {
        tags,
        description:
          'Opens an upload session for a slicer project too large for one request (upload sessions design). After the finish the session’s `result` is `{ state, check }`: `attached`, or `mismatch` when it needs `accept=mismatch`, which nothing kept. Refusals as `PUT /api/plate-versions/{id}/project`; a head that is no zip ends the session with 415 `not_3mf`.',
        params: IdParams,
        body: SessionBody,
        response: {
          201: UploadSessionSchema,
          403: ErrorBody,
          404: ErrorBody,
          413: ErrorBody,
          507: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const version = await deps.plates.version(request.params.id);
      if (version === null) return reply.code(404).send(VersionNotFound);
      const has = (await deps.projects.project(version.id)) !== null;
      if (!mayReplace(request, has)) return reply.code(403).send(ReplaceRefused);
      const options = attachOptions(request, request.body);
      return openSession(request, reply, 'files.upload', (file) =>
        sessionResult(deps.projects.attachToVersion(version.id, file, options)),
      );
    },
  );

  api.get(
    '/api/plate-versions/:id/project',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags,
        description:
          'Downloads the slicer project of a plate version, named after the plate and the version ("Wand handles x4 v3.3mf"). 404 `project_not_found` when it has none.',
        params: IdParams,
        response: { 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const version = await deps.plates.version(request.params.id);
      if (version === null) return reply.code(404).send(VersionNotFound);
      const project = await deps.projects.project(version.id);
      const file = project === null ? null : await deps.projects.files.stat(project.sha256);
      if (file === null) return reply.code(404).send(ProjectNotFound);
      const plate = await deps.plates.get(version.plateId);
      return sendStored(request, reply, deps.projects.files, file, {
        downloadName: `${plate?.name ?? 'plate'} v${version.number}.3mf`,
      });
    },
  );

  api.delete(
    '/api/plate-versions/:id/project',
    {
      config: { permission: 'files.confirm' },
      schema: {
        tags,
        description:
          'Removes the slicer project of a plate version; the version and its gcode stay. 404 `project_not_found` when it has none.',
        params: IdParams,
        response: { 204: Type.Null(), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const version = await deps.plates.version(request.params.id);
      if (version === null) return reply.code(404).send(VersionNotFound);
      if (!(await deps.projects.remove(version.id))) return reply.code(404).send(ProjectNotFound);
      return reply.code(204).send(null);
    },
  );

  /** Refuses whoever may not make plates for beds; false once answered. */
  function mayFill(request: FastifyRequest, reply: FastifyReply): boolean {
    if (request.principal?.permissions.has('files.confirm') === true) return true;
    reply.code(403).send(fail('missing_permission', 'Missing permission files.confirm'));
    return false;
  }

  api.put(
    '/api/plates/fill/project',
    {
      config: { permission: 'catalog.manage' },
      schema: {
        tags,
        description:
          'Gives the farm the slicer project (3MF) of beds that `POST /api/plates/fill` made plates for, so that it can be downloaded from each plate until the plate’s first file comes. It replaces the one a bed had. Also needs `files.confirm` (403 `missing_permission`). 404 `fill_bed_not_found`; 409 `project_mismatch` when the plates of the project do not hold what the beds hold; the refusals of `POST /api/plate-versions/{id}/project/check` apply. A file too large for one request goes through `POST /api/plates/fill/project/sessions`.',
        querystring: Type.Object({
          beds: Type.String({
            pattern: '^[0-9a-f-]{36}(,[0-9a-f-]{36}){0,49}$',
            description: `${BED_IDS} Separated by commas.`,
          }),
        }),
        body: ProjectBody,
        response: {
          200: BedsKept,
          403: ErrorBody,
          404: ErrorBody,
          409: ErrorBody,
          413: ErrorBody,
          415: ErrorBody,
          507: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      if (!mayFill(request, reply)) return reply;
      const file = await receive(request, reply);
      if (file === null) return reply;
      try {
        const result = await deps.projects.keepForBeds(request.query.beds.split(','), file);
        if (result.kind === 'gone') return reply.code(404).send(BedNotFound);
        if (result.kind === 'mismatch') return reply.code(409).send(BedsMismatch);
        return { plateIds: result.plateIds };
      } catch (error) {
        return refusal(reply, error);
      }
    },
  );

  api.post(
    '/api/plates/fill/project/sessions',
    {
      config: { permission: 'catalog.manage' },
      schema: {
        tags,
        description:
          'Opens an upload session for a project of filled beds too large for one request (upload sessions design). After the finish the session’s `result` is what `PUT /api/plates/fill/project` answers, and its refusals are the session’s error.',
        body: Type.Object({
          name: SessionBody.properties.name,
          sizeBytes: SessionBody.properties.sizeBytes,
          beds: BedIds,
        }),
        response: { 201: UploadSessionSchema, 403: ErrorBody, 413: ErrorBody, 507: ErrorBody },
      },
    },
    async (request, reply) => {
      if (!mayFill(request, reply)) return reply;
      const { beds } = request.body;
      return openSession(request, reply, 'catalog.manage', async (file) => {
        const result = await deps.projects.keepForBeds(beds, file);
        if (result.kind === 'gone') {
          throw new UploadSessionError(404, 'fill_bed_not_found', BedNotFound.error);
        }
        if (result.kind === 'mismatch') {
          throw new UploadSessionError(409, 'project_mismatch', BedsMismatch.error);
        }
        return { plateIds: result.plateIds };
      });
    },
  );

  api.get(
    '/api/plates/:id/filled-bed',
    {
      config: { permission: 'catalog.view' },
      schema: {
        tags,
        description:
          'The bed a plate made by `POST /api/plates/fill` waits for: what is on it, where its parts come from and whether the farm has its slicer project. 404 `fill_bed_not_found` for a plate that waits for none, such as one with a version.',
        params: IdParams,
        response: { 200: FilledBedSchema, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const bed = await deps.projects.bedOfPlate(request.params.id);
      if (bed === null) return reply.code(404).send(BedNotFound);
      const { fileName, count, objects, source, project } = bed;
      const file = project === null ? null : await deps.projects.files.stat(project.sha256);
      return {
        fileName,
        count,
        objects: objects.map((object) => ({ ...object, partId: object.partId ?? null })),
        source,
        project:
          project === null || file === null
            ? null
            : { plate: project.plate, plates: project.plates, sizeBytes: file.sizeBytes },
      };
    },
  );

  api.get(
    '/api/plates/:id/project',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags,
        description:
          'Downloads the slicer project of the bed a plate waits for, under the file name the farm knows a sent bed by. 404 `project_not_found` when the farm has none; a version’s project is at `GET /api/plate-versions/{id}/project`.',
        params: IdParams,
        response: { 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const bed = await deps.projects.bedOfPlate(request.params.id);
      const sha256 = bed?.project?.sha256;
      const file = sha256 === undefined ? null : await deps.projects.files.stat(sha256);
      if (bed === null || file === null) return reply.code(404).send(ProjectNotFound);
      return sendStored(request, reply, deps.projects.files, file, {
        downloadName: `${bed.fileName}.3mf`,
        replaceable: true,
      });
    },
  );

  api.put(
    '/api/uploads/:id/project',
    {
      config: { permission: 'files.upload' },
      schema: {
        tags: ['uploads'],
        description:
          'Attaches a slicer project 3MF to a waiting upload, checked against the upload’s file as `PUT /api/plate-versions/{id}/project` checks it; confirming the upload moves the project to the new version, discarding it releases the project. Replacing needs `files.confirm`. 409 `upload_decided` for an upload that no longer waits.',
        params: IdParams,
        querystring: AttachQuery,
        body: ProjectBody,
        response: {
          200: Attached,
          403: ErrorBody,
          404: ErrorBody,
          409: Type.Union([Mismatch, ErrorBody]),
          413: ErrorBody,
          415: ErrorBody,
          507: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const upload = await waitingUpload(request.params.id);
      if (upload === null) return reply.code(404).send(UploadNotFound);
      if (upload.state !== 'waiting') {
        return reply
          .code(409)
          .send(fail('upload_decided', `The upload is ${upload.state} already`));
      }
      if (!mayReplace(request, upload.projectSha256 !== null)) {
        return reply.code(403).send(ReplaceRefused);
      }
      const file = await receive(request, reply);
      if (file === null) return reply;
      try {
        const result = await deps.projects.attachToUpload(
          upload.id,
          file,
          attachOptions(request, request.query),
        );
        if (result.kind === 'mismatch') return reply.code(409).send(mismatchBody(result.check));
        return { state: 'attached' as const, check: result.check };
      } catch (error) {
        return refusal(reply, error);
      }
    },
  );

  api.post(
    '/api/uploads/:id/project/sessions',
    {
      config: { permission: 'files.upload' },
      schema: {
        tags: ['uploads'],
        description:
          'Opens an upload session for the slicer project of a waiting upload, as `POST /api/plate-versions/{id}/project/sessions` does for a version.',
        params: IdParams,
        body: SessionBody,
        response: {
          201: UploadSessionSchema,
          403: ErrorBody,
          404: ErrorBody,
          409: ErrorBody,
          413: ErrorBody,
          507: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const upload = await waitingUpload(request.params.id);
      if (upload === null) return reply.code(404).send(UploadNotFound);
      if (upload.state !== 'waiting') {
        return reply
          .code(409)
          .send(fail('upload_decided', `The upload is ${upload.state} already`));
      }
      if (!mayReplace(request, upload.projectSha256 !== null)) {
        return reply.code(403).send(ReplaceRefused);
      }
      const options = attachOptions(request, request.body);
      return openSession(request, reply, 'files.upload', (file) =>
        sessionResult(deps.projects.attachToUpload(upload.id, file, options)),
      );
    },
  );

  api.delete(
    '/api/uploads/:id/project',
    {
      config: { permission: 'files.confirm' },
      schema: {
        tags: ['uploads'],
        description:
          'Takes the slicer project away from a waiting upload. 404 `project_not_found` when it has none, 409 `upload_decided` for an upload that no longer waits.',
        params: IdParams,
        response: { 204: Type.Null(), 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const upload = await waitingUpload(request.params.id);
      if (upload === null) return reply.code(404).send(UploadNotFound);
      if (upload.projectSha256 === null) return reply.code(404).send(ProjectNotFound);
      try {
        await deps.uploads.setProject(upload.id, null);
      } catch (error) {
        return refusal(reply, error);
      }
      return reply.code(204).send(null);
    },
  );

  async function openSession(
    request: FastifyRequest<{ Body: Pick<Static<typeof SessionBody>, 'name' | 'sizeBytes'> }>,
    reply: FastifyReply,
    permission: string,
    finish: (file: StoredFile) => Promise<unknown>,
  ) {
    const { name, sizeBytes } = request.body;
    const by = request.principal?.userId;
    if (by === undefined) throw new Error('An upload session without a signed-in caller');
    const maxBytes = await deps.projects.maxBytes();
    if (sizeBytes > maxBytes) {
      return reply
        .code(413)
        .send(fail('file_too_large', `The file is larger than ${maxBytes} bytes`));
    }
    try {
      const opened = await deps.uploadSessions.open({
        owner: by,
        permission,
        name,
        sizeBytes,
        head: {
          bytes: ZIP.length,
          check: (head) =>
            ZIP.every((byte, i) => head[i] === byte)
              ? null
              : { status: 415, code: 'not_3mf', message: 'This is not a 3MF project' },
        },
        finish: async (bytes: Readable) => {
          try {
            return await finish(await deps.projects.store(bytes));
          } catch (error) {
            throw sessionError(error);
          }
        },
      });
      return reply.code(201).send(sessionOut(opened));
    } catch (error) {
      if (error instanceof FileStorageError) return sendFileError(reply, error);
      return sendSessionError(reply, error);
    }
  }
}
