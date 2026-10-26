import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FarmRuntime } from '@plastic-barrel/core';
import type { PrinterRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import {
  ApiKey,
  BaseUrl,
  DisplayName,
  ErrorBody,
  Grid,
  IdParams,
  PrinterView,
  Tags,
} from '../schemas.ts';

const NotFound = { error: 'No such printer' };

export function printerRoutes(
  app: FastifyInstance,
  deps: { farm: FarmRuntime; printers: PrinterRepository },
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
          grid: Type.Optional(Grid),
        }),
        response: { 201: PrinterView, 500: ErrorBody },
      },
    },
    async (request, reply) => {
      const created = await deps.printers.create({ adapter: 'moonraker', ...request.body });
      await deps.farm.reload(created.id);
      const view = deps.farm.view(created.id);
      if (view === null)
        return reply.code(500).send({ error: 'Printer was created but did not start' });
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
          grid: Type.Optional(Type.Union([Grid, Type.Null()])),
        }),
        response: { 200: PrinterView, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if ((await deps.printers.get(request.params.id)) === null)
        return reply.code(404).send(NotFound);
      await deps.printers.update(request.params.id, request.body);
      await deps.farm.reload(request.params.id);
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
      await deps.farm.reload(request.params.id);
      return reply.code(204).send(null);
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
        return reply.code(404).send({ error: `No such printers: ${unknown.join(', ')}` });
      return deps.farm.clearNeedsCheck(request.body.ids);
    },
  );
}
