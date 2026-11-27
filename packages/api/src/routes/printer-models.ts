import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  type BedGeometry,
  type Clock,
  describeBed,
  type FarmRuntime,
  type PrinterTechnology,
} from '@plastic-barrel/core';
import {
  FileStorageError,
  type FileStore,
  IMAGE_KIND,
  ModelRuleError,
  type PrinterModelRecord,
  type PrinterModelRepository,
  type PrinterProfileRecord,
  type SlicerEndpointRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import Type, { type Static } from 'typebox';
import { fail } from '../errors.ts';
import { receiveUpload, sendFileError } from '../files.ts';
import {
  Bed,
  DisplayName,
  ErrorBody,
  IdParams,
  PICTURE_LIMIT_TEXT,
  PictureBody,
  PrinterModel,
  PrinterProfile,
  ProfileMode,
  Technology,
} from '../schemas.ts';

const ModelNotFound = fail('model_not_found', 'No such printer model');
const ProfileNotFound = fail('profile_not_found', 'No such printer profile');

const Variant = Type.String({ minLength: 1, maxLength: 20 });
const ShortText = Type.String({ minLength: 1, maxLength: 64 });
const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) =>
  Type.Union([schema, Type.Null()]);

function bedOf(input: Static<typeof Bed>): BedGeometry {
  return {
    polygon: input.polygon as BedGeometry['polygon'],
    exclude: (input.exclude ?? []) as BedGeometry['exclude'],
    maxHeight: input.maxHeight,
  };
}

function bedView(bed: BedGeometry) {
  return { ...bed, ...describeBed(bed.polygon) };
}

export function modelView(model: PrinterModelRecord) {
  return { ...model, bed: bedView(model.bed) };
}

export function profileView(profile: PrinterProfileRecord) {
  return { ...profile, bed: profile.bed === null ? null : bedView(profile.bed) };
}

/** A model or profile in use: 409 naming the printers; an unknown model in a body: 400. */
export function modelRuleStatus(error: ModelRuleError): 400 | 409 {
  return error.code === 'model_in_use' ||
    error.code === 'profile_in_use' ||
    error.code === 'profile_has_plates'
    ? 409
    : 400;
}

const ModelBody = Type.Object({
  vendor: DisplayName,
  name: DisplayName,
  technology: Type.Optional(Technology),
  variants: Type.Optional(Type.Array(Variant, { maxItems: 32 })),
  bed: Bed,
});

const ProfileFields = {
  name: DisplayName,
  variant: Type.Optional(Nullable(Variant)),
  nozzleDiameters: Type.Optional(
    Type.Array(Type.Number({ exclusiveMinimum: 0, maximum: 10 }), {
      maxItems: 16,
      description: 'One per extruder, in mm.',
    }),
  ),
  nozzleType: Type.Optional(Nullable(ShortText)),
  gcodeFlavor: Type.Optional(Nullable(ShortText)),
  mode: Type.Optional(ProfileMode),
  bed: Type.Optional(
    Type.Union([Bed, Type.Null()], { description: 'Its own bed; null to use the model’s.' }),
  ),
};

/** Printer models and profiles (spec 3.2a, 3.2b): what a printer is and how it is set up. */
export function printerModelRoutes(
  app: FastifyInstance,
  deps: {
    farm: FarmRuntime;
    models: PrinterModelRepository;
    files: FileStore;
    clock: Clock;
    slicerEndpoints: SlicerEndpointRepository;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['printer models'];

  function refused(reply: FastifyReply, error: unknown) {
    if (!(error instanceof ModelRuleError)) throw error;
    return reply.code(modelRuleStatus(error)).send(fail(error.code, error.message));
  }

  api.get(
    '/api/printer-models',
    {
      config: { permission: 'printers.view', kiosk: true },
      schema: { tags, response: { 200: Type.Array(PrinterModel) } },
    },
    async () => (await deps.models.listModels()).map(modelView),
  );

  api.post(
    '/api/printer-models',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags,
        description: 'Adds a model entered by hand.',
        body: ModelBody,
        response: { 201: PrinterModel, 400: ErrorBody },
      },
    },
    async (request, reply) => {
      const { bed, technology, ...rest } = request.body;
      const model = await deps.models.createModel({
        ...rest,
        ...(technology === undefined ? {} : { technology: technology as PrinterTechnology }),
        bed: bedOf(bed),
      });
      return reply.code(201).send(modelView(model));
    },
  );

  api.patch(
    '/api/printer-models/:id',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags,
        description:
          'Changes a model. A later import of an imported model replaces what came from its source.',
        params: IdParams,
        body: Type.Partial(ModelBody),
        response: { 200: PrinterModel, 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { bed, technology, ...rest } = request.body;
      const found = await deps.models.updateModel(
        request.params.id,
        {
          ...rest,
          ...(technology === undefined ? {} : { technology: technology as PrinterTechnology }),
          ...(bed === undefined ? {} : { bed: bedOf(bed) }),
        },
        deps.clock.now(),
      );
      const model = found ? await deps.models.getModel(request.params.id) : null;
      return model === null ? reply.code(404).send(ModelNotFound) : modelView(model);
    },
  );

  api.delete(
    '/api/printer-models/:id',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags,
        description: 'Deletes a model with its profiles; refused while a printer uses one of them.',
        params: IdParams,
        response: { 204: Type.Null(), 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        if (!(await deps.models.deleteModel(request.params.id))) {
          return reply.code(404).send(ModelNotFound);
        }
      } catch (error) {
        return refused(reply, error);
      }
      return reply.code(204).send(null);
    },
  );

  api.put(
    '/api/printer-models/:id/image',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags,
        description: `Sets the model’s picture: a PNG, JPEG or WebP file up to ${PICTURE_LIMIT_TEXT}, checked by its content. 413 \`file_too_large\`, 415 \`file_type_not_allowed\` and 507 \`storage_full\` when the file store refuses the file.`,
        params: IdParams,
        body: PictureBody,
        response: {
          200: PrinterModel,
          400: ErrorBody,
          404: ErrorBody,
          413: ErrorBody,
          415: ErrorBody,
          507: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      let sha256: string;
      try {
        sha256 = (await receiveUpload(request, deps.files, IMAGE_KIND)).sha256;
      } catch (error) {
        if (error instanceof FileStorageError) return sendFileError(reply, error);
        throw error;
      }
      if (!(await deps.models.setModelImage(request.params.id, sha256, deps.clock.now()))) {
        return reply.code(404).send(ModelNotFound);
      }
      await deps.farm.refreshAll();
      const model = await deps.models.getModel(request.params.id);
      return model === null ? reply.code(404).send(ModelNotFound) : modelView(model);
    },
  );

  api.delete(
    '/api/printer-models/:id/image',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags,
        description: 'Removes the model’s picture.',
        params: IdParams,
        response: { 200: PrinterModel, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if (!(await deps.models.setModelImage(request.params.id, null, deps.clock.now()))) {
        return reply.code(404).send(ModelNotFound);
      }
      await deps.farm.refreshAll();
      const model = await deps.models.getModel(request.params.id);
      return model === null ? reply.code(404).send(ModelNotFound) : modelView(model);
    },
  );

  api.get(
    '/api/printer-profiles',
    {
      config: { permission: 'printers.view', kiosk: true },
      schema: { tags, response: { 200: Type.Array(PrinterProfile) } },
    },
    async (request) => {
      const profiles = (await deps.models.listProfiles()).map(profileView);
      // Each person who may upload files sees their own slicer addresses (personal slicer addresses).
      const principal = request.principal;
      if (principal?.permissions.has('files.upload') !== true) return profiles;
      const endpoints = await deps.slicerEndpoints.list(principal.userId);
      return profiles.map((profile) => {
        const endpoint = endpoints.find((e) => e.printerProfileId === profile.id);
        return {
          ...profile,
          slicerEndpoint:
            endpoint === undefined
              ? null
              : { id: endpoint.id, lastFileAt: endpoint.lastFileAt?.toISOString() ?? null },
        };
      });
    },
  );

  api.post(
    '/api/printer-profiles',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags,
        description: 'Adds a profile to a model.',
        body: Type.Object({ modelId: Type.String({ format: 'uuid' }), ...ProfileFields }),
        response: { 201: PrinterProfile, 400: ErrorBody },
      },
    },
    async (request, reply) => {
      const { bed, ...rest } = request.body;
      try {
        const profile = await deps.models.createProfile({
          ...rest,
          ...(bed === undefined ? {} : { bed: bed === null ? null : bedOf(bed) }),
        });
        return reply.code(201).send(profileView(profile));
      } catch (error) {
        return refused(reply, error);
      }
    },
  );

  api.patch(
    '/api/printer-profiles/:id',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags,
        params: IdParams,
        description:
          'Changes a profile. A new `mode` is refused with 409 `profile_has_plates` while plates ' +
          'were sliced for the profile, and with 400 `mode_profile` when a printer has it and the ' +
          'mode is copy or mirror.',
        body: Type.Partial(Type.Object(ProfileFields)),
        response: { 200: PrinterProfile, 400: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const { bed, ...rest } = request.body;
      let found: boolean;
      try {
        found = await deps.models.updateProfile(request.params.id, {
          ...rest,
          ...(bed === undefined ? {} : { bed: bed === null ? null : bedOf(bed) }),
        });
      } catch (error) {
        return refused(reply, error);
      }
      const profile = found ? await deps.models.getProfile(request.params.id) : null;
      return profile === null ? reply.code(404).send(ProfileNotFound) : profileView(profile);
    },
  );

  api.delete(
    '/api/printer-profiles/:id',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags,
        description:
          'Deletes a profile. Printers that use it move to `replacementProfileId`, another profile ' +
          'of the same model, in the same transaction; without one a profile in use is refused.',
        params: IdParams,
        querystring: Type.Object({
          replacementProfileId: Type.Optional(
            Type.String({
              format: 'uuid',
              description: 'The profile the printers of the deleted one move to.',
            }),
          ),
        }),
        response: { 204: Type.Null(), 400: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const { replacementProfileId } = request.query;
      try {
        const deleted = await deps.models.deleteProfile(
          request.params.id,
          replacementProfileId === undefined ? {} : { replacementId: replacementProfileId },
        );
        if (!deleted) return reply.code(404).send(ProfileNotFound);
      } catch (error) {
        if (error instanceof ModelRuleError && error.code === 'profile_in_use') {
          return reply
            .code(409)
            .send(
              fail(
                error.code,
                `${error.message}. Give replacementProfileId, another profile of the same ` +
                  'model, to move them to it.',
              ),
            );
        }
        if (error instanceof ModelRuleError && error.code === 'unknown_profile') {
          return reply.code(400).send(fail(error.code, 'No such replacement profile'));
        }
        return refused(reply, error);
      }
      if (replacementProfileId !== undefined) await deps.farm.refreshAll();
      return reply.code(204).send(null);
    },
  );
}
