import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { callSafely, type FarmHooks, PRESET_COLOURS, type QueuePreset } from '@plastic-barrel/core';
import {
  CatalogRuleError,
  FileStorageError,
  type FileStore,
  IMAGE_KIND,
  type MergeEffect,
  type MergeObstacle,
  MergeRefused,
  type MergeSource,
  type PartMergeRepository,
  type PartRepository,
  type StoredPart,
} from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { receiveUpload, sendFileError } from '../files.ts';
import { DisplayName, ErrorBody, IdParams, PICTURE_LIMIT_TEXT, PictureBody } from '../schemas.ts';
import { type CatalogSubject, sendCatalogRuleError } from './catalog-rules.ts';
import { announceQueues } from './queues.ts';

const subject: CatalogSubject = { notFound: 'part_not_found', inUse: 'part_in_use' };
/** The subject of a route about one role of a part: a missing role is not a missing part. */
const roleSubject: CatalogSubject = { notFound: 'part_role_not_found', inUse: 'part_in_use' };

const RoleName = Type.String({
  maxLength: 100,
  description:
    'The name of a colour of the part, such as "ears"; empty only while it is the only one.',
});

/** A colour of a part (M2a spec 2.1); the API calls it a role. */
export const PartRoleSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.String({ description: 'Empty while it is the part’s only colour.' }),
  position: Type.Integer({ minimum: 0, description: 'The order within the part, from 0.' }),
});

/** A part as the API sends it (M2a spec 2.1). */
export const PartSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.String(),
  archived: Type.Boolean({ description: 'An archived part goes on no new BOM line or order.' }),
  imageId: Type.Union([Type.String(), Type.Null()], {
    description: 'The part’s picture, served at `GET /api/images/{id}`; null for none.',
  }),
  roles: Type.Array(PartRoleSchema, {
    description: 'The colours of the part in order; at least one.',
  }),
  mergedNames: Type.Array(Type.String(), {
    description:
      'The names of the parts that were merged into it, the last merged first; files from the slicer are known by them too.',
  }),
});

const Id = Type.String({ format: 'uuid' });

const MergeBody = Type.Object({
  from: Type.Array(
    Type.Object({
      partId: Type.String({ format: 'uuid', description: 'A part that goes into this one.' }),
      colours: Type.Optional(
        Type.Record(Type.String({ format: 'uuid' }), Id, {
          description:
            'Each colour (role) of that part with the colour of this part it is. Left out, they pair by name and the rest in their order.',
        }),
      ),
    }),
    {
      minItems: 1,
      maxItems: 50,
      description: 'The parts to merge into this one; they are gone after it.',
    },
  ),
});

const OfPart = {
  partId: Type.String({ format: 'uuid', description: 'The part to merge it is about.' }),
};
const ObstacleSchema = Type.Union(
  [
    Type.Object(
      { kind: Type.Literal('colour_count'), ...OfPart },
      { description: 'The parts have different numbers of colours.' },
    ),
    Type.Object(
      { kind: Type.Literal('order'), ...OfPart, orderId: Id, name: Type.String() },
      { description: 'An active or paused order needs both parts with different colour rules.' },
    ),
    Type.Object(
      {
        kind: Type.Literal('row'),
        ...OfPart,
        queueId: Id,
        name: Type.Union([Type.String(), Type.Null()], {
          description: 'The queue’s name; null for a queue the farm made, which goes by `preset`.',
        }),
        preset: Type.Union([
          Type.Unsafe<QueuePreset>({ type: 'string', enum: Object.keys(PRESET_COLOURS) }),
          Type.Null(),
        ]),
        owner: Type.String({ description: 'The name of the queue’s location or printer.' }),
      },
      { description: 'A row of the queue makes both parts with different colour rules.' },
    ),
    Type.Object(
      {
        kind: Type.Literal('plate'),
        ...OfPart,
        plateId: Id,
        name: Type.String(),
        version: Type.Integer({ description: 'The number of the version.' }),
      },
      { description: 'A plate version that can print prints the two parts from different slots.' },
    ),
  ],
  { description: 'Why the parts cannot become one while it stands.' },
);

const Named = Type.Object({ id: Id, name: Type.String() });

/** What a merge changes (merging parts spec 5). */
const MergePreviewSchema = Type.Object({
  products: Type.Array(
    Type.Object({
      id: Id,
      name: Type.String(),
      quantity: Type.Union([Type.Integer(), Type.Null()], {
        description:
          'How many of the part one kit needs after the merge, for a product that had both parts; null for one that had only the merged part.',
      }),
    }),
    { description: 'The products whose lines change.' },
  ),
  plates: Type.Array(Named, { description: 'The plates that give a merged part.' }),
  orders: Type.Array(
    Type.Object({
      id: Id,
      name: Type.String(),
      completes: Type.Boolean({
        description: 'Whether the order is done once the parts of both count together.',
      }),
    }),
    { description: 'The active and paused orders that need a merged part.' },
  ),
  closedOrders: Type.Integer({ description: 'How many done and cancelled orders change.' }),
  rows: Type.Integer({ description: 'How many queue rows make a merged part.' }),
  prints: Type.Integer({ description: 'How many prints made a merged part or make it now.' }),
  running: Type.Integer({ description: 'How many of those prints have not ended.' }),
  pauses: Type.Boolean({
    description: 'Whether a pause of a merged part comes to hold for the part that stays.',
  }),
  obstacles: Type.Array(ObstacleSchema, {
    description: 'What is in the way; the merge is refused while there is any.',
  }),
});

/** The 409 of a merge that something is in the way of. */
const PartsDifferBody = Type.Object({
  error: Type.String(),
  code: Type.Literal('merge_blocked'),
  obstacles: Type.Array(ObstacleSchema),
});

const RoleParams = Type.Object({
  id: Type.String({ format: 'uuid' }),
  roleId: Type.String({ format: 'uuid' }),
});

function partOut(part: StoredPart) {
  return {
    id: part.id,
    name: part.name,
    archived: part.archived,
    imageId: part.imageId,
    roles: part.roles.map((role) => ({ id: role.id, name: role.name, position: role.position })),
    mergedNames: part.mergedNames,
  };
}

function previewOut(effect: MergeEffect) {
  const { queueIds: _, ...shown } = effect;
  return shown;
}

/** The parts of a merge as the repository takes them. */
const sourcesOf = (
  from: Array<{ partId: string; colours?: Record<string, string> }>,
): MergeSource[] =>
  from.map(({ partId, colours }) => ({ partId, ...(colours === undefined ? {} : { colours }) }));

/** Answers a refused merge; any other error goes on. */
function sendMergeError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof CatalogRuleError) return sendCatalogRuleError(reply, error, subject);
  if (!(error instanceof MergeRefused)) throw error;
  const obstacles: MergeObstacle[] = error.obstacles;
  return reply.code(409).send({ ...fail('merge_blocked', error.message), obstacles });
}

/**
 * Parts and their colours, which the API calls roles (M2a spec 2.1). Everyone signed in reads them;
 * `catalog.manage` changes them and `catalog.merge` merges them (merging parts spec).
 */
export function partRoutes(
  app: FastifyInstance,
  deps: {
    parts: PartRepository;
    partMerges: PartMergeRepository;
    files: FileStore;
    hooks: FarmHooks;
    onHookError: (error: unknown, tap: string) => void;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['parts'];
  const manage = { permission: 'catalog.manage' } as const;

  api.get(
    '/api/parts',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags,
        description:
          'Parts by name with their colours. `archived` keeps only archived or only active ones.',
        querystring: Type.Object({ archived: Type.Optional(Type.Boolean()) }),
        response: { 200: Type.Array(PartSchema) },
      },
    },
    async (request) => {
      const { archived } = request.query;
      const parts = await deps.parts.list(archived === undefined ? {} : { archived });
      return parts.map(partOut);
    },
  );

  api.post(
    '/api/parts',
    {
      config: manage,
      schema: {
        tags,
        description: 'Adds a part with one unnamed colour.',
        body: Type.Object({ name: DisplayName }),
        response: { 201: PartSchema },
      },
    },
    async (request, reply) =>
      reply.code(201).send(partOut(await deps.parts.create(request.body.name))),
  );

  api.get(
    '/api/parts/:id',
    {
      config: { permission: 'catalog.view' },
      schema: {
        tags,
        description:
          'One part. The id of a part that was merged into another gives the part it went into.',
        params: IdParams,
        response: { 200: PartSchema, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const part = (await deps.parts.get(id)) ?? (await deps.parts.mergedInto(id));
      if (part === null) {
        return sendCatalogRuleError(
          reply,
          new CatalogRuleError('not_found', 'No such part'),
          subject,
        );
      }
      return partOut(part);
    },
  );

  api.post(
    '/api/parts/:id/merge/preview',
    {
      config: { permission: 'catalog.merge' },
      schema: {
        tags,
        description:
          'What merging parts into this one would change, and what is in the way. Changes nothing.',
        params: IdParams,
        body: MergeBody,
        response: { 200: MergePreviewSchema, 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        const sources = sourcesOf(request.body.from);
        return previewOut(await deps.partMerges.preview(request.params.id, sources));
      } catch (error) {
        return sendMergeError(reply, error);
      }
    },
  );

  api.post(
    '/api/parts/:id/merge',
    {
      config: { permission: 'catalog.merge' },
      schema: {
        tags,
        description:
          'Merges parts into this one: everything that names them names this part from then on, and they are gone. It cannot be undone. 409 `merge_blocked` while something in work tells the parts apart by colour.',
        params: IdParams,
        body: MergeBody,
        response: { 200: PartSchema, 400: ErrorBody, 404: ErrorBody, 409: PartsDifferBody },
      },
    },
    async (request, reply) => {
      try {
        const { part, effect } = await deps.partMerges.merge(
          request.params.id,
          sourcesOf(request.body.from),
          request.principal?.userId ?? null,
        );
        for (const { id } of effect.orders) {
          await callSafely(deps.hooks.orderChanged, { orderId: id }, deps.onHookError);
        }
        await announceQueues(deps.hooks, effect.queueIds, deps.onHookError);
        return partOut(part);
      } catch (error) {
        return sendMergeError(reply, error);
      }
    },
  );

  api.patch(
    '/api/parts/:id',
    {
      config: manage,
      schema: {
        tags,
        description: 'Renames a part, archives it or restores it; fields left out stay.',
        params: IdParams,
        body: Type.Object({
          name: Type.Optional(DisplayName),
          archived: Type.Optional(Type.Boolean()),
        }),
        response: { 200: PartSchema, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      try {
        let part = await deps.parts.get(id);
        if (part === null) throw new CatalogRuleError('not_found', 'No such part');
        if (request.body.name !== undefined) part = await deps.parts.rename(id, request.body.name);
        if (request.body.archived !== undefined) {
          part = await deps.parts.archive(id, request.body.archived);
        }
        return partOut(part);
      } catch (error) {
        if (error instanceof CatalogRuleError) return sendCatalogRuleError(reply, error, subject);
        throw error;
      }
    },
  );

  api.delete(
    '/api/parts/:id',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Deletes a part nothing refers to. One on a BOM line answers 409 `part_in_use`; archive ' +
          'it instead (M2a spec 3.7).',
        params: IdParams,
        response: { 204: Type.Null(), 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        await deps.parts.delete(request.params.id);
        return reply.code(204).send(null);
      } catch (error) {
        if (error instanceof CatalogRuleError) return sendCatalogRuleError(reply, error, subject);
        throw error;
      }
    },
  );

  api.post(
    '/api/parts/:id/roles',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Adds a colour at the end. Every colour of a part with several needs a name: 400 ' +
          '`unnamed_role` while the first one has none or the new one is empty.',
        params: IdParams,
        body: Type.Object({ name: RoleName }),
        response: { 201: PartSchema, 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        const part = await deps.parts.addRole(request.params.id, request.body.name);
        return reply.code(201).send(partOut(part));
      } catch (error) {
        if (error instanceof CatalogRuleError) return sendCatalogRuleError(reply, error, subject);
        throw error;
      }
    },
  );

  api.put(
    '/api/parts/:id/roles/order',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Puts the colours in the order given. `roleIds` lists every colour of the part once ' +
          '(400 `role_mismatch` otherwise).',
        params: IdParams,
        body: Type.Object({
          roleIds: Type.Array(Type.String({ format: 'uuid' }), { maxItems: 100 }),
        }),
        response: { 200: PartSchema, 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        return partOut(await deps.parts.reorderRoles(request.params.id, request.body.roleIds));
      } catch (error) {
        if (error instanceof CatalogRuleError) return sendCatalogRuleError(reply, error, subject);
        throw error;
      }
    },
  );

  api.patch(
    '/api/parts/:id/roles/:roleId',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Renames a colour. Renaming is always allowed, but never to empty while the part has several.',
        params: RoleParams,
        body: Type.Object({ name: RoleName }),
        response: { 200: PartSchema, 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { id, roleId } = request.params;
      if ((await deps.parts.get(id)) === null) {
        return sendCatalogRuleError(
          reply,
          new CatalogRuleError('not_found', 'No such part'),
          subject,
        );
      }
      try {
        return partOut(await deps.parts.renameRole(id, roleId, request.body.name));
      } catch (error) {
        if (error instanceof CatalogRuleError)
          return sendCatalogRuleError(reply, error, roleSubject);
        throw error;
      }
    },
  );

  api.delete(
    '/api/parts/:id/roles/:roleId',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Removes a colour of a part. The last one stays (409 `last_role`); one that stock, an ' +
          'order or a plate version uses cannot be removed (409 `part_in_use`).',
        params: RoleParams,
        response: { 200: PartSchema, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const { id, roleId } = request.params;
      if ((await deps.parts.get(id)) === null) {
        return sendCatalogRuleError(
          reply,
          new CatalogRuleError('not_found', 'No such part'),
          subject,
        );
      }
      try {
        return partOut(await deps.parts.removeRole(id, roleId));
      } catch (error) {
        if (error instanceof CatalogRuleError)
          return sendCatalogRuleError(reply, error, roleSubject);
        throw error;
      }
    },
  );

  api.put(
    '/api/parts/:id/picture',
    {
      config: manage,
      schema: {
        tags,
        description: `Sets the part’s picture: a PNG, JPEG or WebP file up to ${PICTURE_LIMIT_TEXT}, checked by its content. The picture it replaces is released. 413 \`file_too_large\`, 415 \`file_type_not_allowed\` and 507 \`storage_full\` when the file store refuses the file.`,
        params: IdParams,
        body: PictureBody,
        response: {
          200: PartSchema,
          400: ErrorBody,
          404: ErrorBody,
          413: ErrorBody,
          415: ErrorBody,
          507: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      if ((await deps.parts.get(request.params.id)) === null) {
        return sendCatalogRuleError(
          reply,
          new CatalogRuleError('not_found', 'No such part'),
          subject,
        );
      }
      let sha256: string;
      try {
        sha256 = (await receiveUpload(request, deps.files, IMAGE_KIND)).sha256;
      } catch (error) {
        if (error instanceof FileStorageError) return sendFileError(reply, error);
        throw error;
      }
      try {
        return partOut(await deps.parts.setPicture(request.params.id, sha256));
      } catch (error) {
        if (error instanceof CatalogRuleError) return sendCatalogRuleError(reply, error, subject);
        throw error;
      }
    },
  );

  api.delete(
    '/api/parts/:id/picture',
    {
      config: manage,
      schema: {
        tags,
        description: 'Removes the part’s picture.',
        params: IdParams,
        response: { 200: PartSchema, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        return partOut(await deps.parts.setPicture(request.params.id, null));
      } catch (error) {
        if (error instanceof CatalogRuleError) return sendCatalogRuleError(reply, error, subject);
        throw error;
      }
    },
  );
}
