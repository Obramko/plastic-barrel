import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { type FarmRuntime, LANGUAGES, type Language } from '@plastic-barrel/core';
import type { AccountRepository, ChannelRepository, PrintRunRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import type { Principal } from '../auth/plugin.ts';
import { ErrorBody, fail } from '../errors.ts';
import { shownBy, showsPrinter } from '../kiosk-shows.ts';
import { StopCauseSchema } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';
import type { StopExplanations, StopReader } from '../stop-explanations.ts';
import { ActorQuery, ChatParams, linkedChatUser } from './chat-person.ts';

const Uuid = Type.String({ format: 'uuid' });
const LanguageField = Type.Optional(
  Type.Unsafe<Language>({
    type: 'string',
    enum: [...LANGUAGES],
    description: 'The language of the texts; the reader’s own when left out.',
  }),
);
const LanguageQuery = Type.Object({ language: LanguageField });

const Explanation = Type.Object({
  cause: StopCauseSchema,
  message: Type.String({ description: 'Klipper’s own message, its first line, as it came.' }),
  what: Type.String({ description: 'What happened, in plain words.' }),
  together: Type.Union(
    [
      Type.Object({
        sentence: Type.String(),
        printers: Type.Array(Type.Object({ id: Uuid, name: Type.String() })),
      }),
      Type.Null(),
    ],
    {
      description:
        'The other printers of the same location that stopped within ten seconds, which points at the power they share; null when none did or the cause has nothing to do with power. It names only printers the reader sees.',
    },
  ),
  checks: Type.Array(Type.String(), { description: 'What to check, in order; one to three.' }),
});

const NOT_EXPLAINED = fail('not_explained', 'The farm has no explanation for it, or it is gone');
const tags = ['printers'];

/** Why a printer stopped, in plain words and on request only (explain printer stops spec, part 1). */
export function stopExplanationRoutes(
  app: FastifyInstance,
  deps: {
    stopExplanations: StopExplanations;
    farm: Pick<FarmRuntime, 'view'>;
    runs: Pick<PrintRunRepository, 'get'>;
    channels: ChannelRepository;
    accounts: AccountRepository;
    settings: SettingsService;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  const languageOf = async (asked: Language | undefined, userId: string) =>
    asked ?? (await deps.settings.effective(userId)).language;
  const readerOf = async (
    principal: Principal | null,
    asked: Language | undefined,
  ): Promise<StopReader> => ({
    language: await languageOf(asked, principal?.userId ?? ''),
    shows: shownBy(principal),
  });
  /** Whether a kiosk that shows part of the farm shows the printer; everyone else sees them all. */
  const sees = (reader: StopReader, printerId: string | null): boolean => {
    if (reader.shows === null) return true;
    const view = printerId === null ? null : deps.farm.view(printerId);
    return view !== null && showsPrinter(reader.shows, view);
  };

  api.get(
    '/api/printers/:id/log/:entryId/explanation',
    {
      config: { permission: 'printers.view', kiosk: true },
      schema: {
        tags,
        description:
          'Explains a Klipper stop from the printer log (`klipper_shutdown` or `klipper_error`) in plain words: what happened, which printers stopped with it and what to check. The texts are the farm’s own; nothing is asked of the printer or of an AI. 404 `not_explained` for a stop the farm does not know, any other entry and an entry that is gone.',
        params: Type.Object({ id: Uuid, entryId: Uuid }),
        querystring: LanguageQuery,
        response: { 200: Explanation, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const reader = await readerOf(request.principal, request.query.language);
      const { id, entryId } = request.params;
      const explanation = sees(reader, id)
        ? await deps.stopExplanations.ofLogEntry(id, entryId, reader)
        : null;
      return explanation ?? reply.code(404).send(NOT_EXPLAINED);
    },
  );

  api.get(
    '/api/print-runs/:id/explanation',
    {
      config: { permission: 'authenticated', kiosk: true },
      schema: {
        tags: ['print runs'],
        description:
          'Explains why a print failed, as `GET /api/printers/{id}/log/{entryId}/explanation` does, for a run whose `stopCause` is not null. A run that ended with no words of the printer takes the Klipper stop logged on its printer within a minute of its end. 404 `not_explained` otherwise.',
        params: Type.Object({ id: Uuid }),
        querystring: LanguageQuery,
        response: { 200: Explanation, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const reader = await readerOf(request.principal, request.query.language);
      const run = await deps.runs.get(request.params.id);
      const explanation =
        run !== null && sees(reader, run.printerId)
          ? await deps.stopExplanations.ofRun(run.id, reader)
          : null;
      return explanation ?? reply.code(404).send(NOT_EXPLAINED);
    },
  );

  api.get(
    '/api/channel-links/:channel/:address/notifications/:id/explanation',
    {
      config: { permission: 'channels.link' },
      schema: {
        tags: ['channels'],
        description:
          'Explains the stop a notification told of, for a linked chat: the button under a notification whose `stopCause` is not null. It answers as `GET /api/printers/{id}/log/{entryId}/explanation` does. 404 `link_not_found` for a chat or a person nobody linked, 404 `not_explained` for a notification that is gone or tells of no stop the farm knows, 403 when the person lacks `printers.view`.',
        params: Type.Object({ ...ChatParams.properties, id: Uuid }),
        querystring: Type.Object({ ...ActorQuery.properties, language: LanguageField }),
        response: {
          200: Type.Object({
            printerName: Type.String({ description: 'The printer the notification is about.' }),
            ...Explanation.properties,
          }),
          403: ErrorBody,
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const { actor, language } = request.query;
      const user = await linkedChatUser(deps, request.params, reply, 'printers.view', actor);
      if (user === null) return reply;
      const explanation = await deps.stopExplanations.ofNotification(request.params.id, {
        language: await languageOf(language, user.userId),
        shows: null,
      });
      return explanation ?? reply.code(404).send(NOT_EXPLAINED);
    },
  );
}
