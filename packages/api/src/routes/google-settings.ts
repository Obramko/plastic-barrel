import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { type Clock, effectiveSettings, ON_OFF, type OnOff } from '@plastic-barrel/core';
import type { FarmSecretRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { DateTime, ErrorBody } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';

/** Where Google sends the browser back after sign-in (Google spec 4.2). */
export const GOOGLE_CALLBACK_PATH = '/api/auth/google/callback';
/** Where Google sends the Chat app's events (Google spec 4.2). */
export const GOOGLE_CHAT_EVENTS_PATH = '/ext/google-chat/events';

/** The addresses Google Cloud needs, made from the farm's public address; null while it is empty. */
export function googleAddresses(publicUrl: string): {
  redirectUrl: string | null;
  eventUrl: string | null;
} {
  if (publicUrl === '') return { redirectUrl: null, eventUrl: null };
  return {
    redirectUrl: `${publicUrl}${GOOGLE_CALLBACK_PATH}`,
    eventUrl: `${publicUrl}${GOOGLE_CHAT_EVENTS_PATH}`,
  };
}

const SecretState = Type.Object({
  configured: Type.Boolean({
    description: 'Whether the client secret is set. The secret itself is never sent.',
  }),
  updatedAt: Type.Union([DateTime, Type.Null()], { description: 'When it was last set.' }),
});

const GoogleSettings = Type.Object({
  clientId: Type.String({
    description:
      'The OAuth client ID (`googleClientId` of the farm settings, changed with `PUT /api/settings/farm`); empty while unset.',
  }),
  clientSecret: SecretState,
  newUsers: Type.Unsafe<OnOff>({
    type: 'string',
    enum: [...ON_OFF],
    description: 'Whether new users may sign in (`googleNewUsers` of the farm settings).',
  }),
  domains: Type.String({
    description:
      'The Workspace domains whose accounts may get a new user, separated by commas (`googleDomains` of the farm settings).',
  }),
  redirectUrl: Type.Union([Type.String(), Type.Null()], {
    description:
      'The redirect address to register with the OAuth client, `{publicUrl}/api/auth/google/callback`; null while the farm’s public address is empty.',
  }),
  eventUrl: Type.Union([Type.String(), Type.Null()], {
    description:
      'The HTTP endpoint address of the Chat app, `{publicUrl}/ext/google-chat/events`; null while the farm’s public address is empty.',
  }),
});

/**
 * The farm's Google settings in one answer (Google spec 4.3): the client ID, whether the client
 * secret is set, the new-user settings and the addresses Google Cloud needs. The client secret is a
 * farm secret and is written only.
 */
export function googleSettingsRoutes(
  app: FastifyInstance,
  deps: { secrets: FarmSecretRepository; settings: SettingsService; clock: Clock },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['settings'];
  const config = { permission: 'settings.manage' as const };

  async function secretState() {
    const updatedAt = await deps.secrets.updatedAt('google_client_secret');
    return { configured: updatedAt !== null, updatedAt };
  }

  api.get(
    '/api/settings/google',
    {
      config,
      schema: {
        tags,
        description:
          'The farm’s Google settings and the addresses to enter in Google Cloud; never the client secret.',
        response: { 200: GoogleSettings },
      },
    },
    async () => {
      const farm = effectiveSettings(await deps.settings.farm(), {});
      return {
        clientId: farm.googleClientId,
        clientSecret: await secretState(),
        newUsers: farm.googleNewUsers,
        domains: farm.googleDomains,
        ...googleAddresses(farm.publicUrl),
      };
    },
  );

  api.put(
    '/api/settings/google/client-secret',
    {
      config,
      schema: {
        tags,
        description:
          'Sets the OAuth client secret. It is stored encrypted and never sent back; the answer says only that it is set and when.',
        body: Type.Object({
          value: Type.String({ minLength: 1, maxLength: 255, pattern: '^[\\x21-\\x7e]+$' }),
        }),
        response: { 200: SecretState, 400: ErrorBody },
      },
    },
    async (request) => {
      await deps.secrets.set('google_client_secret', request.body.value, deps.clock.now());
      return secretState();
    },
  );

  api.delete(
    '/api/settings/google/client-secret',
    {
      config,
      schema: {
        tags,
        description: 'Removes the OAuth client secret, which turns sign-in with Google off.',
        response: { 200: SecretState },
      },
    },
    async () => {
      await deps.secrets.clear('google_client_secret');
      return secretState();
    },
  );
}
