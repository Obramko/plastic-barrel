import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { type FarmRuntime, PlateInUseError } from '@plastic-barrel/core';
import {
  type ImageRepository,
  ModelRuleError,
  PlaceRuleError,
  type PrinterRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { ImageBody, readImage } from '../images.ts';
import {
  ApiKey,
  BaseUrl,
  DisplayName,
  ErrorBody,
  IdParams,
  Placement,
  PrinterView,
  Tags,
} from '../schemas.ts';
import { placeRuleStatus } from './places.ts';
import { modelRuleStatus } from './printer-models.ts';

const NotFound = fail('printer_not_found', 'No such printer');

const ProfileId = Type.Union([Type.String({ format: 'uuid' }), Type.Null()], {
  description: 'The printer’s profile (spec 3.2b); null for none.',
});

export function printerRoutes(
  app: FastifyInstance,
  deps: { farm: FarmRuntime; printers: PrinterRepository; images: ImageRepository },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['printers'];

  api.get(
    '/api/printers',
    {
      config: { permission: 'printers.view' },
      schema: { tags, response: { 200: Type.Array(PrinterView) } },
    },
    async () => deps.farm.views().sort((a, b) => a.name.localeCompare(b.name)),
  );

  api.get(
    '/api/printers/:id',
    {
      config: { permission: 'printers.view' },
      schema: { tags, params: IdParams, response: { 200: PrinterView, 404: ErrorBody } },
    },
    async (request, reply) => deps.farm.view(request.params.id) ?? reply.code(404).send(NotFound),
  );

  api.get(
    '/api/printers/:id/connection',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags,
        description:
          'Where the core reaches the printer. The API key itself is never returned (spec 5.2.5).',
        params: IdParams,
        response: {
          200: Type.Object({
            adapter: Type.String(),
            baseUrl: Type.String(),
            hasApiKey: Type.Boolean(),
          }),
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const printer = await deps.printers.get(request.params.id);
      if (printer === null) return reply.code(404).send(NotFound);
      return {
        adapter: printer.adapter,
        baseUrl: printer.baseUrl,
        hasApiKey: await deps.printers.hasSecret(printer.id),
      };
    },
  );

  api.post(
    '/api/printers',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags,
        body: Type.Object({
          name: DisplayName,
          baseUrl: BaseUrl,
          apiKey: Type.Union([ApiKey, Type.Null()]),
          tags: Type.Optional(Tags),
          placement: Type.Optional(Type.Union([Placement, Type.Null()])),
          profileId: Type.Optional(ProfileId),
        }),
        response: { 201: PrinterView, 400: ErrorBody, 409: ErrorBody, 500: ErrorBody },
      },
    },
    async (request, reply) => {
      let created: Awaited<ReturnType<PrinterRepository['create']>>;
      try {
        created = await deps.printers.create({ adapter: 'moonraker', ...request.body });
      } catch (error) {
        if (error instanceof PlaceRuleError)
          return reply.code(placeRuleStatus(error)).send(fail(error.code, error.message));
        if (error instanceof ModelRuleError)
          return reply.code(modelRuleStatus(error)).send(fail(error.code, error.message));
        throw error;
      }
      await deps.farm.reload(created.id);
      const view = deps.farm.view(created.id);
      if (view === null)
        return reply
          .code(500)
          .send(fail('printer_not_started', 'Printer was created but did not start'));
      return reply.code(201).send(view);
    },
  );

  api.patch(
    '/api/printers/:id',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags,
        params: IdParams,
        body: Type.Object({
          name: Type.Optional(DisplayName),
          baseUrl: Type.Optional(BaseUrl),
          apiKey: Type.Optional(Type.Union([ApiKey, Type.Null()])),
          tags: Type.Optional(Tags),
          placement: Type.Optional(Type.Union([Placement, Type.Null()])),
          profileId: Type.Optional(ProfileId),
        }),
        response: { 200: PrinterView, 400: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const existing = await deps.printers.get(request.params.id);
      if (existing === null) return reply.code(404).send(NotFound);
      try {
        await deps.printers.update(request.params.id, request.body);
      } catch (error) {
        if (error instanceof PlaceRuleError)
          return reply.code(placeRuleStatus(error)).send(fail(error.code, error.message));
        if (error instanceof ModelRuleError)
          return reply.code(modelRuleStatus(error)).send(fail(error.code, error.message));
        throw error;
      }
      // Only a new address or key needs a new connection; a move or a rename keeps it online.
      const reconnect =
        request.body.apiKey !== undefined ||
        (request.body.baseUrl !== undefined && request.body.baseUrl !== existing.baseUrl);
      if (reconnect) await deps.farm.reload(request.params.id);
      else await deps.farm.refresh(request.params.id);
      return deps.farm.view(request.params.id) ?? reply.code(404).send(NotFound);
    },
  );

  api.delete(
    '/api/printers/:id',
    {
      config: { permission: 'printers.manage' },
      schema: { tags, params: IdParams, response: { 204: Type.Null(), 404: ErrorBody } },
    },
    async (request, reply) => {
      if (!(await deps.printers.delete(request.params.id))) return reply.code(404).send(NotFound);
      await deps.images.prune();
      await deps.farm.reload(request.params.id);
      return reply.code(204).send(null);
    },
  );

  api.put(
    '/api/printers/:id/photo',
    {
      config: { permission: 'printers.manage' },
      bodyLimit: ImageBody.limit,
      schema: {
        tags,
        description: `Sets the printer’s own photo (spec 3.2c): a PNG, JPEG or WebP file up to ${ImageBody.limitText}, checked by its content. It replaces the model’s picture on this printer.`,
        params: IdParams,
        body: ImageBody.schema,
        response: { 200: PrinterView, 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const image = readImage(request.body);
      if (image === null) return reply.code(400).send(ImageBody.invalid);
      const imageId = await deps.images.put(image);
      const found = await deps.printers.setPhoto(request.params.id, imageId);
      await deps.images.prune();
      if (!found) return reply.code(404).send(NotFound);
      await deps.farm.refresh(request.params.id);
      return deps.farm.view(request.params.id) ?? reply.code(404).send(NotFound);
    },
  );

  api.delete(
    '/api/printers/:id/photo',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags,
        description: 'Removes the printer’s own photo, so it shows its model’s picture again.',
        params: IdParams,
        response: { 200: PrinterView, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if (!(await deps.printers.setPhoto(request.params.id, null))) {
        return reply.code(404).send(NotFound);
      }
      await deps.images.prune();
      await deps.farm.refresh(request.params.id);
      return deps.farm.view(request.params.id) ?? reply.code(404).send(NotFound);
    },
  );

  api.put(
    '/api/printers/:id/mode',
    {
      config: { permission: 'printers.operate' },
      schema: {
        tags,
        params: IdParams,
        body: Type.Object({
          mode: Type.Union([
            Type.Literal('auto'),
            Type.Literal('manual'),
            Type.Literal('out_of_service'),
          ]),
        }),
        response: { 200: PrinterView, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if (deps.farm.view(request.params.id) === null) return reply.code(404).send(NotFound);
      return deps.farm.setMode(request.params.id, request.body.mode);
    },
  );

  api.post(
    '/api/printers/needs-check/clear',
    {
      config: { permission: 'printers.operate' },
      schema: {
        tags,
        body: Type.Object({
          ids: Type.Array(Type.String({ format: 'uuid' }), { minItems: 1, maxItems: 500 }),
        }),
        response: { 200: Type.Array(PrinterView), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const unknown = request.body.ids.filter((id) => deps.farm.view(id) === null);
      if (unknown.length > 0)
        return reply
          .code(404)
          .send(fail('printer_not_found', `No such printers: ${unknown.join(', ')}`));
      return deps.farm.clearNeedsCheck(request.body.ids);
    },
  );

  api.post(
    '/api/printers/plate-cleared',
    {
      config: { permission: 'printers.operate' },
      schema: {
        tags,
        description:
          'Says that a person took the prints off these printers, so their plates are clear (spec ' +
          '4.2.5); a check a printer waits for stays. It counts as a visit (`lastVisitAt` of ' +
          '`GET /api/visit`) when at least one plate waited to be cleared. A clearing hold ' +
          '(`GET /api/hold`) does not refuse it: the hold asks people not to clear, but a plate ' +
          'that was cleared anyway is recorded. When any printer is printing or paused, nothing is ' +
          'cleared and the answer is 409 naming those printers.',
        body: Type.Object({
          ids: Type.Array(Type.String({ format: 'uuid' }), { minItems: 1, maxItems: 500 }),
        }),
        response: { 200: Type.Array(PrinterView), 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const unknown = request.body.ids.filter((id) => deps.farm.view(id) === null);
      if (unknown.length > 0)
        return reply
          .code(404)
          .send(fail('printer_not_found', `No such printers: ${unknown.join(', ')}`));
      try {
        return await deps.farm.clearPlates(request.body.ids);
      } catch (error) {
        if (!(error instanceof PlateInUseError)) throw error;
        const names = error.printers.map((printer) => printer.name).join(', ');
        const verb = error.printers.length === 1 ? 'is' : 'are';
        return reply
          .code(409)
          .send(
            fail(
              'plate_in_use',
              `Cannot clear the plate while a print is on it: ${names} ${verb} printing or paused.`,
            ),
          );
      }
    },
  );
}
