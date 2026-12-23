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
import type { AuthorizeParams, ClientSignIn } from '../ai-clients/sign-in.ts';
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

const Param = Type.Optional(Type.String({ maxLength: 2048 }));
const Params = Type.Object(
  {
    response_type: Param,
    client_id: Param,
    redirect_uri: Param,
    code_challenge: Param,
    code_challenge_method: Param,
    state: Param,
    resource: Param,
  },
  { description: 'The parameters the client sent the person to `/authorize` with, as they came.' },
);

const config = { permission: 'ai.connect' as const };
const tags = ['ai-clients'];

const FEATURE_OFF = '404 `feature_off` while the farm setting `aiClientsFeature` is `off`.';

/** The AI clients a person let read the farm (MCP design, "Looking after connections"). */
export function aiClientRoutes(
  app: FastifyInstance,
  deps: {
    access: AiClientAccess;
    clients: AiClientRepository;
    signIn: ClientSignIn;
    clock: Clock;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const { access, clients, signIn, clock } = deps;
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

  api.get(
    '/api/ai-clients/request',
    {
      config,
      onRequest: [onRequest, sessionOnly],
      schema: {
        tags,
        description: `Checks the request of an AI client that sent you to \`/authorize\`, for the page that asks whether to let it in. 403 \`session_required\` for an API token. ${FEATURE_OFF}`,
        querystring: Params,
        response: {
          200: Type.Object({
            outcome: Type.Union(
              [
                Type.Literal('ask'),
                Type.Literal('client_unreadable'),
                Type.Literal('return_mismatch'),
                Type.Literal('refused'),
              ],
              {
                description:
                  '`ask`: show who asks and let the person decide; `client_unreadable`: the document that says who the client is could not be read; `return_mismatch`: the request does not come from that client, so send nobody anywhere; `refused`: the client asked wrongly and hears of it at `redirectTo`.',
              },
            ),
            client: Type.Union(
              [
                Type.Object({
                  name: Type.String({
                    description: 'What the client calls itself. Nobody checked it.',
                  }),
                  host: Type.String({ description: 'The host the farm read that at.' }),
                  returnHost: Type.String({ description: 'The host the answer goes to.' }),
                  local: Type.Boolean({
                    description:
                      'Whether it is a program on the person’s own computer, which could use any name.',
                  }),
                }),
                Type.Null(),
              ],
              { description: 'Who asks; only with `ask`.' },
            ),
            parts: Type.Array(Part, { description: 'The parts you may let it see.' }),
            redirectTo: Type.Union([Type.String(), Type.Null()], {
              description:
                'Where the client hears what was wrong; only with `refused`. Send the browser there only when the person asks for it.',
            }),
          }),
          403: ErrorBody,
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const checked = await signIn.check(request.query as AuthorizeParams);
      return {
        outcome:
          checked.kind === 'page_error'
            ? checked.code
            : checked.kind === 'ask'
              ? ('ask' as const)
              : ('refused' as const),
        client: checked.kind === 'ask' ? checked.client : null,
        parts: offered(request.principal as Principal),
        redirectTo: checked.kind === 'client_error' ? checked.redirectTo : null,
      };
    },
  );

  api.post(
    '/api/ai-clients/request',
    {
      config,
      onRequest: [onRequest, sessionOnly],
      schema: {
        tags,
        description: `Your answer to an AI client that asks to read the farm: the parts it may see, or null to refuse. The connection appears once the client has used the answer, within a minute. 400 \`permissions_not_held\` when you may see none of the parts. 400 \`client_unchecked\` when the farm could not read who asks, or the request does not come from it. 403 \`session_required\` for an API token. ${FEATURE_OFF}`,
        body: Type.Object({
          request: Params,
          parts: Type.Union([Type.Array(Part, { minItems: 1, uniqueItems: true }), Type.Null()]),
        }),
        response: {
          200: Type.Object({
            redirectTo: Type.String({ description: 'Where to send the browser now.' }),
          }),
          400: ErrorBody,
          403: ErrorBody,
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const person = request.principal as Principal;
      const { request: params, parts } = request.body;
      const answered = await signIn.answer(params as AuthorizeParams, person, parts);
      if ('refused' in answered) {
        const why =
          answered.refused === 'client_unchecked'
            ? 'The client could not be checked'
            : 'There is nothing you could let this client see';
        return reply.code(400).send(fail(answered.refused, why));
      }
      app.log.info(
        { person: person.username, client: params.client_id, parts },
        parts === null ? 'An AI client was refused' : 'An AI client was let in',
      );
      return reply.header('cache-control', 'no-store').send(answered);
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
