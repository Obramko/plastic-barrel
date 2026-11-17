import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import Type from 'typebox';
import { CredentialsUnavailable, type GoogleChatCredentials } from '../channel-credentials.ts';
import { fail } from '../errors.ts';
import { DateTime, ErrorBody } from '../schemas.ts';

/**
 * Short-lived credentials for channel extensions whose service needs a long-lived secret (Google
 * spec 6.4): the core keeps the secret and hands out a token that expires. Google Chat is the only
 * such channel so far.
 */
export function channelCredentialRoutes(
  app: FastifyInstance,
  deps: { googleChat: GoogleChatCredentials; log: FastifyBaseLogger },
): void {
  app.withTypeProvider<TypeBoxTypeProvider>().post(
    '/api/channel-credentials/:channel',
    {
      config: { permission: 'channels.credentials' },
      schema: {
        tags: ['channels'],
        description:
          'A short-lived access token for the channel’s service, so the extension never holds the farm’s long-lived secret. `google-chat`: a token with the scope `https://www.googleapis.com/auth/chat.bot`, signed with the service account key of the Google settings and valid about an hour; the same token comes back until five minutes before it expires. 409 `not_configured` while no key is set, 502 `credentials_refused` when Google refuses the key or cannot be reached, 404 for a channel that has no credentials.',
        params: Type.Object({ channel: Type.String({ pattern: '^[a-z][a-z0-9-]{0,31}$' }) }),
        response: {
          200: Type.Object({ accessToken: Type.String(), expiresAt: DateTime }),
          404: ErrorBody,
          409: ErrorBody,
          502: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      if (request.params.channel !== 'google-chat') {
        return reply.code(404).send(fail('not_found', 'This channel has no credentials'));
      }
      try {
        return await deps.googleChat.token();
      } catch (error) {
        if (!(error instanceof CredentialsUnavailable)) throw error;
        if (error.reason === 'not_configured') {
          return reply
            .code(409)
            .send(fail('not_configured', 'No Google Chat service account key is set'));
        }
        // Never the cause: it may carry the signed request.
        deps.log.warn('Google refused the Google Chat credentials or could not be reached');
        return reply
          .code(502)
          .send(fail('credentials_refused', 'Google gave no token for the farm’s key'));
      }
    },
  );
}
