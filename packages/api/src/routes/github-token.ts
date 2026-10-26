import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { Clock } from '@plastic-barrel/core';
import type { FarmSecretRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { DateTime, ErrorBody } from '../schemas.ts';

const TokenState = Type.Object({
  configured: Type.Boolean({
    description: 'Whether a token is set. The token itself is never sent.',
  }),
  updatedAt: Type.Union([DateTime, Type.Null()], { description: 'When it was last set.' }),
});

/**
 * The optional GitHub token the server sends with requests to GitHub, such as an import from Orca
 * Slicer's printer database (spec 4.12.5). Without one GitHub allows 60 API requests an hour per
 * address; a classic token with no scopes raises that to 5,000.
 */
export function githubTokenRoutes(
  app: FastifyInstance,
  deps: { secrets: FarmSecretRepository; clock: Clock },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['settings'];

  async function state() {
    const updatedAt = await deps.secrets.updatedAt('github_token');
    return { configured: updatedAt !== null, updatedAt };
  }

  api.get(
    '/api/settings/github-token',
    {
      config: { permission: 'settings.manage' },
      schema: {
        tags,
        description: 'Whether the farm has a GitHub token; never the token.',
        response: { 200: TokenState },
      },
    },
    async () => state(),
  );

  api.put(
    '/api/settings/github-token',
    {
      config: { permission: 'settings.manage' },
      schema: {
        tags,
        description:
          'Sets the GitHub token, or removes it with null. It is stored encrypted and used from the next request to GitHub on.',
        body: Type.Object({
          token: Type.Union([
            Type.String({ minLength: 1, maxLength: 255, pattern: '^[\\x21-\\x7e]+$' }),
            Type.Null(),
          ]),
        }),
        response: { 200: TokenState, 400: ErrorBody },
      },
    },
    async (request) => {
      const { token } = request.body;
      if (token === null || token === '') await deps.secrets.clear('github_token');
      else await deps.secrets.set('github_token', token, deps.clock.now());
      return state();
    },
  );
}
