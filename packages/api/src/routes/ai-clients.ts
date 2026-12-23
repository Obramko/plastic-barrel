import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  ACCESS_PARTS,
  type AccessPart,
  type Clock,
  offeredParts,
  shownParts,
} from '@plastic-barrel/core';
import type { AiClientConnection, AiClientRepository } from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import Type, { type Static } from 'typebox';
import type { AiClientAccess } from '../ai-clients/access.ts';
import type { Principal } from '../auth/plugin.ts';
import { newToken } from '../auth/tokens.ts';
import { fail } from '../errors.ts';
import { DisplayName, ErrorBody, IdParams } from '../schemas.ts';

const Part = Type.Unsafe<AccessPart>({
  type: 'string',
  enum: [...ACCESS_PARTS],
  description:
    'A part of the farm: `printers`; `production`: queues and the prints of the last seven days; `orders`; `customers`: whose order it is, only together with `orders`; `people`: logins, visits and who is at the farm; `stock`: filament, parts, products and plates.',
});

const Connection = Type.Object({
  id: Type.String({ format: 'uuid' }),
  kind: Type.Union([Type.Literal('oauth'), Type.Literal('token')], {
    description: 'How it signs in: through the page that asks, or with a token made by hand.',
  }),
  name: Type.String({
    description: 'What the client calls itself, or the name given to the token.',
  }),
  returnHost: Type.Union([Type.String(), Type.Null()], {
    description: 'The host the sign-in went back to; null for a token.',
  }),
  parts: Type.Array(Part, {
    description: 'What it sees now: the parts chosen for it that you may still see.',
  }),
  createdAt: Type.String({ format: 'date-time' }),
  lastUsedAt: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
});

const config = { permission: 'ai.connect' as const };
const tags = ['ai-clients'];

const FEATURE_OFF = '404 `feature_off` while the farm setting `aiClientsFeature` is `off`.';

/** The AI clients a person let read the farm (MCP design, "Looking after connections"). */
export function aiClientRoutes(
  app: FastifyInstance,
  deps: { access: AiClientAccess; clients: AiClientRepository; clock: Clock },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const { access, clients, clock } = deps;
  const offered = (person: Principal) => offeredParts(access.topics(person));
  const onRequest = access.whenOn;
  /** Changing what reads the farm takes the person: a program with an API token may not. */
  const sessionOnly = async (request: FastifyRequest, reply: FastifyReply) => {
    if (request.principal?.via === 'session') return;
    return reply
      .code(403)
      .send(fail('session_required', 'Manage AI clients from a signed-in session'));
  };

  api.get(
    '/api/ai-clients',
    {
      config,
      onRequest,
      schema: {
        tags,
        description: `The AI clients you let read the farm over MCP, and what a new one can get. ${FEATURE_OFF}`,
        response: {
          200: Type.Object({
            address: Type.Union([Type.String(), Type.Null()], {
              description:
                'The address to give a client that signs in through a browser; null when the farm’s public address is not set, is not `https` or has a path. A client with a token takes `/mcp` of any address the farm answers at.',
            }),
            reachable: Type.Boolean({
              description: 'Whether clients on the internet can reach that address.',
            }),
            parts: Type.Array(Part, { description: 'The parts you may let a client see.' }),
            connections: Type.Array(Connection),
          }),
          404: ErrorBody,
        },
      },
    },
    async (request) => {
      const person = request.principal as Principal;
      const parts = offered(person);
      const origin = await access.origin();
      const mine = await clients.list(person.userId);
      return {
        address: origin === null ? null : `${origin}/mcp`,
        reachable: origin?.startsWith('https:') ?? false,
        parts,
        connections: mine.map((one) => shown(one, parts)),
      };
    },
  );

  api.post(
    '/api/ai-clients/tokens',
    {
      config,
      onRequest: [onRequest, sessionOnly],
      schema: {
        tags,
        description: `Makes a token for an AI client that cannot sign in through a browser. It opens \`/mcp\` and nothing else, and works until you delete the connection; \`token\` is shown only here. 400 when a part is not yours to see; 403 \`session_required\` for an API token. ${FEATURE_OFF}`,
        body: Type.Object({
          name: DisplayName,
          parts: Type.Array(Part, { minItems: 1, uniqueItems: true }),
        }),
        response: {
          201: Type.Intersect([Connection, Type.Object({ token: Type.String() })]),
          400: ErrorBody,
          403: ErrorBody,
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const person = request.principal as Principal;
      const parts = shownParts(request.body.parts, offered(person));
      if (parts.length !== request.body.parts.length) {
        return reply
          .code(400)
          .send(fail('permissions_not_held', 'You cannot let a client see a part you do not see'));
      }
      const token = newToken();
      const connection = await clients.create(
        {
          userId: person.userId,
          kind: 'token',
          name: request.body.name,
          clientId: null,
          returnHost: null,
          parts,
        },
        [{ hash: token.hash, kind: 'static', expiresAt: null }],
        clock.now(),
        false,
      );
      app.log.info(
        { person: person.username, client: connection.name, parts },
        'An AI client was connected with a token',
      );
      return reply
        .code(201)
        .header('cache-control', 'no-store')
        .send({ ...shown(connection, parts), token: token.value });
    },
  );

  api.delete(
    '/api/ai-clients/:id',
    {
      config,
      onRequest: [onRequest, sessionOnly],
      schema: {
        tags,
        description: `Disconnects one of your AI clients: its tokens stop working at once. 403 \`session_required\` for an API token; 404 \`not_found\` when you have no such client. ${FEATURE_OFF}`,
        params: IdParams,
        response: { 204: Type.Null(), 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const person = request.principal as Principal;
      if (!(await clients.delete(person.userId, request.params.id))) {
        return reply.code(404).send(fail('not_found', 'You have no such AI client'));
      }
      app.log.info(
        { person: person.username, connection: request.params.id },
        'An AI client was disconnected',
      );
      return reply.code(204).send(null);
    },
  );
}

function shown(one: AiClientConnection, offered: AccessPart[]): Static<typeof Connection> {
  return {
    id: one.id,
    kind: one.kind,
    name: one.name,
    returnHost: one.returnHost,
    parts: shownParts(one.parts, offered),
    createdAt: one.createdAt.toISOString(),
    lastUsedAt: one.lastUsedAt?.toISOString() ?? null,
  };
}
