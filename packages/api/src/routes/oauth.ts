import type { FastifyInstance, FastifyReply } from 'fastify';
import type { AiClientAccess } from '../ai-clients/access.ts';
import type { ClientSignIn } from '../ai-clients/sign-in.ts';
import { fail } from '../errors.ts';

const FORM = 'application/x-www-form-urlencoded';
const FORM_MAX = 16 * 1024;

/** Where `/mcp` says how to sign in, for the farm at `origin`. */
export const metadataUrl = (origin: string) => `${origin}/.well-known/oauth-protected-resource/mcp`;

/**
 * The addresses an AI client uses to sign in by itself (MCP design, "Signing a client in"): what the
 * farm offers, and the trade of a code or a refresh token. The page that asks the person is the web
 * app's `/authorize`.
 */
export async function oauthRoutes(
  app: FastifyInstance,
  { access, signIn }: { access: AiClientAccess; signIn: ClientSignIn },
): Promise<void> {
  const shared = {
    config: { permission: null },
    schema: { hide: true },
    onRequest: access.whenOn,
  };
  const metadata = (url: string, of: (origin: string) => object) =>
    app.get(url, shared, async (_request, reply: FastifyReply) => {
      const origin = await access.origin();
      if (origin === null) {
        return reply
          .code(404)
          .send(fail('not_found', 'The farm has no public address to sign in at'));
      }
      return of(origin);
    });

  const resource = (origin: string) => ({
    resource: `${origin}/mcp`,
    authorization_servers: [origin],
    bearer_methods_supported: ['header'],
  });
  metadata('/.well-known/oauth-protected-resource/mcp', resource);
  metadata('/.well-known/oauth-protected-resource', resource);
  metadata('/.well-known/oauth-authorization-server', (origin) => ({
    issuer: origin,
    authorization_endpoint: `${origin}/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  }));

  // Within a scope of its own, as no other route takes a form.
  await app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser(FORM, { parseAs: 'string' }, (_request, body, done) =>
      done(null, new URLSearchParams(String(body))),
    );
    scope.post('/oauth/token', { ...shared, bodyLimit: FORM_MAX }, async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const form = request.body instanceof URLSearchParams ? request.body : new URLSearchParams();
      const fields = Object.fromEntries(form);
      const repeats = Object.keys(fields).length !== form.size;
      const trade = repeats
        ? ({ ok: false, error: 'invalid_request' } as const)
        : await signIn.trade(fields);
      if (!trade.ok) return reply.code(400).send({ error: trade.error });
      return {
        access_token: trade.accessToken,
        token_type: 'Bearer',
        expires_in: trade.expiresIn,
        refresh_token: trade.refreshToken,
      };
    });
  });
}
