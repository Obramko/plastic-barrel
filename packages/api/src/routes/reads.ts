import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';

/** Marks a request the server makes to itself as one read of `POST /api/reads`. */
const READ_HEADER = 'x-pb-read-in-batch';

/** What a read takes from the request it is part of: who asks, and in which language. */
const PASSED_ON = ['authorization', 'cookie', 'accept-language'] as const;

/** How many reads one request may hold. */
export const MAX_READS = 20;

/**
 * Whether the route answers a GET with JSON. A picture, a file, a camera stream or the event stream
 * has no place in a JSON answer, and reading one whole into memory could take long or never end.
 */
function answersJson(request: FastifyRequest): boolean {
  if (request.routeOptions.config?.websocket === true) return false;
  const response = request.routeOptions.schema?.response as Record<string, unknown> | undefined;
  const ok = response?.['200'];
  if (typeof ok !== 'object' || ok === null) return false;
  return !('content' in ok) && (ok as { format?: unknown }).format !== 'binary';
}

/**
 * Refuses a read of `POST /api/reads` that a route cannot answer with JSON, before anything else
 * runs for it. Register it before the auth plugin, so it covers every route and checks no
 * credentials for a read it refuses.
 */
export function refuseReadsWithoutJson(app: FastifyInstance): void {
  app.addHook('onRequest', async (request, reply) => {
    if (request.headers[READ_HEADER] === undefined) return;
    if (request.routeOptions.config?.permission === undefined) return; // Not found: Fastify answers 404.
    if (request.method === 'GET' && answersJson(request)) return;
    return reply
      .code(400)
      .send(fail('not_read_in_batch', `${request.url} does not answer with JSON`));
  });
}

/**
 * Several GET reads in one request (spec 12.4am): a client that needs the printers, the visit and
 * the locations at the same moment asks once. Each read runs as its own GET with the caller's
 * credentials, so its permission, kiosk rules and answer are those of the GET alone.
 */
export function readRoutes(app: FastifyInstance): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  api.post(
    '/api/reads',
    {
      config: { permission: 'authenticated', kiosk: true },
      schema: {
        tags: ['reads'],
        description:
          `Runs up to ${MAX_READS} GET requests of this API in one request and answers each with ` +
          'the status and JSON body it would have alone, in the order asked. Each read checks its ' +
          'own permission, so one can fail while the rest succeed. A path names its query, such as ' +
          '`/api/print-runs?open=true`. A route that does not answer with JSON (a picture, a file, a ' +
          'camera stream, the event stream) is not run: its read answers 400 `not_read_in_batch`.',
        body: Type.Object({
          reads: Type.Array(Type.String({ pattern: '^/api/', maxLength: 2048 }), {
            minItems: 1,
            maxItems: MAX_READS,
            description: 'The paths to GET, each with its query string.',
          }),
        }),
        response: {
          200: Type.Object({
            results: Type.Array(
              Type.Object({
                status: Type.Integer({ description: 'The HTTP status the GET answered.' }),
                body: Type.Unknown({ description: 'Its JSON body; null when it had none.' }),
              }),
            ),
          }),
        },
      },
    },
    async (request) => {
      const headers: Record<string, string> = { [READ_HEADER]: '1' };
      for (const name of PASSED_ON) {
        const value = request.headers[name];
        if (typeof value === 'string') headers[name] = value;
      }
      const results = await Promise.all(
        request.body.reads.map(async (url) => {
          const answer = await app.inject({ method: 'GET', url, headers });
          const json = String(answer.headers['content-type'] ?? '').includes('application/json');
          return { status: answer.statusCode, body: json ? answer.json() : null };
        }),
      );
      return { results };
    },
  );
}
