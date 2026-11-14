import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { compileOnFirstUse } from './schema-compilers.ts';

const apps: FastifyInstance[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

/** A server with one route that takes a cat toy and answers with it, compiled as `lazy` says. */
function server(lazy: boolean, schema?: Record<string, unknown>): FastifyInstance {
  const app = Fastify(lazy ? { schemaController: { compilersFactory: compileOnFirstUse() } } : {});
  apps.push(app);
  app.post(
    '/toys/:id',
    {
      schema: schema ?? {
        params: {
          type: 'object',
          properties: { id: { type: 'integer' } },
          required: ['id'],
        },
        body: {
          type: 'object',
          properties: { name: { type: 'string', minLength: 1 }, feathers: { type: 'integer' } },
          required: ['name'],
        },
        response: {
          200: {
            type: 'object',
            properties: { id: { type: 'integer' }, name: { type: 'string' } },
          },
        },
      },
    },
    async (request) => ({ ...(request.params as object), ...(request.body as object) }),
  );
  return app;
}

const broken = {
  body: { type: 'object', properties: { name: { $ref: '#/definitions/missing' } } },
};

describe('schemas compiled on first use', () => {
  it('a server starts with a schema that does not compile', async () => {
    await expect(server(false, broken).ready()).rejects.toThrow();
    const lazy = server(true, broken);
    await lazy.ready();
    const reply = await lazy.inject({ method: 'POST', url: '/toys/1', payload: { name: 'Wand' } });
    expect(reply.statusCode).toBe(500);
  });

  it('validate, coerce and serialize as the compilers at start do', async () => {
    const requests = [
      { url: '/toys/7', payload: { name: 'Laser mouse', feathers: 3 } },
      { url: '/toys/7', payload: { name: '' } },
      { url: '/toys/7', payload: { feathers: 2 } },
      { url: '/toys/seven', payload: { name: 'Wand' } },
    ];
    for (const request of requests) {
      const answers = await Promise.all(
        [server(false), server(true)].map((app) => app.inject({ method: 'POST', ...request })),
      );
      const [eager, lazy] = answers.map((reply) => ({
        status: reply.statusCode,
        body: reply.body,
      }));
      expect(lazy).toEqual(eager);
    }
    // The answer holds only what its schema names, and the id coerced to a number.
    const reply = await server(true).inject({
      method: 'POST',
      url: '/toys/7',
      payload: { name: 'Laser mouse', feathers: 3 },
    });
    expect(reply.json()).toEqual({ id: 7, name: 'Laser mouse' });
  });
});
