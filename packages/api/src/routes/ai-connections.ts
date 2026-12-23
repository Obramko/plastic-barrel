import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  AI_PRESETS,
  checkConnection,
  checkTools,
  listModels,
  textModelFor,
} from '@plastic-barrel/adapter-ai';
import {
  AI_USES,
  type AiUseId,
  askForColours,
  askForParts,
  type Clock,
  isAiUseId,
  TextModelError,
  useExtras,
} from '@plastic-barrel/core';
import {
  type AiConnection,
  AiConnectionError,
  type AiConnectionRepository,
  type AiConnectionSecrets,
} from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import type { AiKeyWatch, CheckOutcome } from '../ai-key-watch.ts';
import { fail } from '../errors.ts';
import { ErrorBody, IdParams } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';
import type { AskColourAi } from './colour-suggestions.ts';
import type { AskPartAi } from './part-suggestions.ts';
import { isRealDate } from './schedules.ts';

const NotFound = fail('ai_connection_not_found', 'No such AI connection');
const UnknownPreset = fail('unknown_ai_preset', 'No such AI preset');
const NameTaken = fail('ai_connection_name_taken', 'Another AI connection has that name');
const AddressRequired = fail('ai_address_required', 'This preset needs the address of the API');
const BadDate = fail('invalid_request', 'Key valid until is not a real date');

export interface AiConnectionDeps {
  connections: AiConnectionRepository;
  settings: Pick<SettingsService, 'farm' | 'setFarm'>;
  /** How the server reaches providers; tests give a fake. */
  fetchFn: typeof fetch;
  /** How long the farm waits for an AI, in milliseconds (colour suggestions spec, "Limits"). */
  limitMs: number;
  clock: Clock;
  /** What is told of the keys (AI key expiry spec); a change of a key or its date ends it. */
  keys: Pick<AiKeyWatch, 'recordCheck' | 'keyChanged' | 'removed'>;
  onError: (error: unknown, tap: string) => void;
}

const Failure = Type.Union(
  [
    Type.Literal('timeout'),
    Type.Literal('rate_limited'),
    Type.Literal('key_rejected'),
    Type.Literal('refused'),
    Type.Literal('unreachable'),
    Type.Literal('bad_answer'),
  ],
  {
    description:
      '`timeout`: no answer within the limit; `rate_limited`: the provider has too many requests (429, or overloaded); `key_rejected`: it rejected the key (401 or 403); `refused`: it refused the model or the request; `unreachable`: it could not be reached or failed; `bad_answer`: it answered with something the farm cannot read.',
  },
);

const Kind = Type.Union([Type.Literal('openai'), Type.Literal('anthropic')]);
const Address = Type.String({ minLength: 1, maxLength: 2048, pattern: '^https?://' });
const Key = Type.String({
  maxLength: 1000,
  description: 'The API key. Stored encrypted and never sent back.',
});
const KeyValidUntil = Type.Union(
  [Type.String({ pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' }), Type.Null()],
  {
    description:
      'The last day the key is valid, "YYYY-MM-DD", from the provider; null for none. The farm reminds a month and a week before.',
  },
);

const PresetSchema = Type.Object({
  id: Type.String(),
  label: Type.String(),
  kind: Kind,
  baseUrl: Type.Union([Type.String(), Type.Null()]),
  keyUrl: Type.Union([Type.String(), Type.Null()], {
    description: 'Where to get a key; null when none is needed or there is no single page.',
  }),
  needsKey: Type.Boolean(),
  editableAddress: Type.Boolean(),
  trainingWarning: Type.Boolean({
    description: 'The free tier may use requests for training.',
  }),
  checkedModels: Type.Array(Type.String(), {
    description: 'Models that sorted the colour test set well.',
  }),
  commandModels: Type.Object(
    { simple: Type.Array(Type.String()), smart: Type.Array(Type.String()) },
    { description: 'Models that passed the trial of commands in the bot, by `commandsMode`.' },
  ),
});

const ConnectionSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.String(),
  preset: Type.String(),
  kind: Kind,
  baseUrl: Type.String(),
  model: Type.String(),
  acceptsImages: Type.Boolean(),
  hasKey: Type.Boolean({ description: 'Whether a key is stored; the key itself is never sent.' }),
  checkedAt: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
  keyValidUntil: Type.Union([Type.String(), Type.Null()], {
    description: 'The last day the key is valid, "YYYY-MM-DD"; null when nobody entered one.',
  }),
  keyRejectedAt: Type.Union([Type.String({ format: 'date-time' }), Type.Null()], {
    description: 'Since when checks find the key rejected by the provider; null while it works.',
  }),
});

const CheckSchema = Type.Object({
  ok: Type.Boolean(),
  ms: Type.Union([Type.Integer(), Type.Null()], { description: 'How long the answer took.' }),
  reason: Type.Union([Failure, Type.Null()]),
  message: Type.Union([Type.String(), Type.Null()], {
    description: "The provider's own words when it failed, without the key.",
  }),
});

function connectionOut(connection: AiConnection) {
  return {
    id: connection.id,
    name: connection.name,
    preset: connection.preset,
    kind: connection.kind,
    baseUrl: connection.baseUrl,
    model: connection.model,
    acceptsImages: connection.acceptsImages,
    hasKey: connection.hasKey,
    checkedAt: connection.checkedAt?.toISOString() ?? null,
    keyValidUntil: connection.keyValidUntil,
    keyRejectedAt: connection.keyRejectedAt?.toISOString() ?? null,
  };
}

/** A missing or empty date, or a real one. */
function realOrNone(date: string | null | undefined): boolean {
  return date == null || isRealDate(date);
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505';
}

function failureOf(error: unknown): { reason: TextModelError['failure']; message: string } {
  return error instanceof TextModelError
    ? { reason: error.failure, message: error.message }
    : { reason: 'unreachable', message: 'The AI could not be reached.' };
}

/**
 * The AI connections section of Farm settings (colour suggestions spec, "AI connections"): the
 * presets, the connections, their models and checks, and which connection each use asks. All of it
 * is `settings.manage`, as it chooses where the farm sends data.
 */
export function aiConnectionRoutes(app: FastifyInstance, deps: AiConnectionDeps): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['AI connections'];
  const config = { permission: 'settings.manage' } as const;
  const limit = () => AbortSignal.timeout(deps.limitMs);
  const warn = (tap: string) => (error: unknown) => deps.onError(error, `ai-keys-${tap}`);
  /** The smart mode is chosen for one model: another one has not shown that it can call tools. */
  const simpleCommands = async () => {
    if ((await deps.settings.farm()).commandsMode === 'smart') {
      await deps.settings.setFarm({ commandsMode: 'simple' });
    }
  };
  const servesCommands = async (id: string) =>
    (await deps.connections.connectionFor('commands'))?.id === id;
  // The reminders follow without holding up the answer.
  const keysChanged = (id: string) => void deps.keys.keyChanged(id).catch(warn('changed'));

  api.get(
    '/api/settings/ai-presets',
    {
      config,
      schema: {
        tags,
        summary: 'The ready AI providers a connection can start from',
        response: { 200: Type.Array(PresetSchema) },
      },
    },
    async () =>
      AI_PRESETS.map((preset) => ({ ...preset, checkedModels: [...preset.checkedModels] })),
  );

  api.get(
    '/api/settings/ai-connections',
    {
      config,
      schema: {
        tags,
        summary: 'The AI connections',
        response: { 200: Type.Array(ConnectionSchema) },
      },
    },
    async () => (await deps.connections.list()).map(connectionOut),
  );

  api.post(
    '/api/settings/ai-connections',
    {
      config,
      schema: {
        tags,
        summary: 'Add an AI connection',
        body: Type.Object({
          name: Type.String({ minLength: 1, maxLength: 200 }),
          preset: Type.String({ description: 'The preset id, such as `openrouter`.' }),
          baseUrl: Type.Optional(Address),
          model: Type.String({ minLength: 1, maxLength: 200 }),
          acceptsImages: Type.Boolean(),
          key: Type.Optional(Key),
          keyValidUntil: Type.Optional(KeyValidUntil),
        }),
        response: { 201: ConnectionSchema, 400: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const body = request.body;
      const preset = AI_PRESETS.find((p) => p.id === body.preset);
      if (preset === undefined) return reply.code(400).send(UnknownPreset);
      const baseUrl = preset.editableAddress ? (body.baseUrl ?? preset.baseUrl) : preset.baseUrl;
      if (baseUrl === null) return reply.code(400).send(AddressRequired);
      if (!realOrNone(body.keyValidUntil)) return reply.code(400).send(BadDate);
      try {
        const created = await deps.connections.create(
          {
            name: body.name,
            preset: preset.id,
            kind: preset.kind,
            baseUrl,
            model: body.model,
            acceptsImages: body.acceptsImages,
            key: body.key ?? null,
            keyValidUntil: body.keyValidUntil ?? null,
          },
          deps.clock.now(),
        );
        if (created.keyValidUntil !== null) keysChanged(created.id);
        return reply.code(201).send(connectionOut(created));
      } catch (error) {
        if (isUniqueViolation(error)) return reply.code(409).send(NameTaken);
        throw error;
      }
    },
  );

  api.patch(
    '/api/settings/ai-connections/:id',
    {
      config,
      schema: {
        tags,
        summary: 'Change an AI connection',
        params: IdParams,
        body: Type.Object({
          name: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
          baseUrl: Type.Optional(Address),
          model: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
          acceptsImages: Type.Optional(Type.Boolean()),
          key: Type.Optional(
            Type.Union([Key, Type.Null()], {
              description:
                'A new key; null removes the stored one, left out keeps it. A new key without `keyValidUntil` has no date.',
            }),
          ),
          keyValidUntil: Type.Optional(KeyValidUntil),
        }),
        response: { 200: ConnectionSchema, 400: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const current = (await deps.connections.list()).find((c) => c.id === request.params.id);
      if (current === undefined) return reply.code(404).send(NotFound);
      const preset = AI_PRESETS.find((p) => p.id === current.preset);
      if (request.body.baseUrl !== undefined && preset?.editableAddress === false) {
        return reply.code(400).send(fail('invalid_request', "This preset's address is fixed"));
      }
      if (!realOrNone(request.body.keyValidUntil)) return reply.code(400).send(BadDate);
      try {
        const updated = await deps.connections.update(current.id, request.body);
        if (updated === null) return reply.code(404).send(NotFound);
        const { key, keyValidUntil } = request.body;
        const answersDifferently =
          updated.model !== current.model || updated.baseUrl !== current.baseUrl;
        if (answersDifferently && (await servesCommands(current.id))) await simpleCommands();
        if (key === null) void deps.keys.removed(current.id).catch(warn('removed'));
        else if (key !== undefined || keyValidUntil !== undefined) keysChanged(current.id);
        return connectionOut(updated);
      } catch (error) {
        if (isUniqueViolation(error)) return reply.code(409).send(NameTaken);
        throw error;
      }
    },
  );

  api.delete(
    '/api/settings/ai-connections/:id',
    {
      config,
      schema: {
        tags,
        summary: 'Remove an AI connection; the uses that picked it are not used any more',
        params: IdParams,
        response: { 204: Type.Null(), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if (!(await deps.connections.remove(request.params.id))) {
        return reply.code(404).send(NotFound);
      }
      void deps.keys.removed(request.params.id).catch(warn('removed'));
      return reply.code(204).send(null);
    },
  );

  /** Runs a check of a stored connection and records how its key fared. */
  async function check(id: string, run: (config: AiConnectionSecrets) => Promise<{ ms: number }>) {
    const secrets = await deps.connections.config(id);
    if (secrets === null) return null;
    try {
      const { ms } = await run(secrets);
      await deps.keys.recordCheck(id, { ok: true });
      return { ok: true, ms, reason: null, message: null };
    } catch (error) {
      const failure = failureOf(error);
      await deps.keys.recordCheck(id, { ok: false, failure: failure.reason });
      return { ok: false, ms: null, ...failure };
    }
  }

  api.post(
    '/api/settings/ai-connections/:id/check',
    {
      config,
      schema: {
        tags,
        summary: 'Ask the model a one-word question to see that the connection works',
        params: IdParams,
        response: { 200: CheckSchema, 404: ErrorBody },
      },
    },
    async (request, reply) =>
      (await check(request.params.id, (secrets) =>
        checkConnection(secrets, limit(), deps.fetchFn),
      )) ?? reply.code(404).send(NotFound),
  );

  api.post(
    '/api/settings/ai-connections/:id/check-tools',
    {
      config,
      schema: {
        tags,
        summary: 'Ask the model to call a tool that does nothing, to see that it can',
        params: IdParams,
        response: { 200: CheckSchema, 404: ErrorBody },
      },
    },
    async (request, reply) =>
      (await check(request.params.id, (secrets) => checkTools(secrets, limit(), deps.fetchFn))) ??
      reply.code(404).send(NotFound),
  );

  api.post(
    '/api/settings/ai-models',
    {
      config,
      schema: {
        tags,
        summary: "A provider's models, with a new key or a stored connection's key",
        body: Type.Object({
          preset: Type.String(),
          baseUrl: Type.Optional(Address),
          key: Type.Optional(Key),
          connectionId: Type.Optional(
            Type.String({ format: 'uuid', description: 'Use the key stored for this connection.' }),
          ),
        }),
        response: {
          200: Type.Object({
            models: Type.Array(
              Type.Object({
                id: Type.String(),
                acceptsImages: Type.Union([Type.Boolean(), Type.Null()], {
                  description: 'Null where the provider does not say.',
                }),
              }),
            ),
          }),
          400: ErrorBody,
          404: ErrorBody,
          502: Type.Object({ reason: Failure, message: Type.String() }),
        },
      },
    },
    async (request, reply) => {
      const body = request.body;
      const preset = AI_PRESETS.find((p) => p.id === body.preset);
      if (preset === undefined) return reply.code(400).send(UnknownPreset);
      let key = body.key ?? null;
      let baseUrl = preset.editableAddress ? (body.baseUrl ?? preset.baseUrl) : preset.baseUrl;
      if (body.connectionId !== undefined) {
        const stored = await deps.connections.config(body.connectionId);
        if (stored === null) return reply.code(404).send(NotFound);
        key = body.key ?? stored.key;
        baseUrl = preset.editableAddress ? (body.baseUrl ?? stored.baseUrl) : baseUrl;
      }
      if (baseUrl === null) return reply.code(400).send(AddressRequired);
      try {
        return {
          models: await listModels({ kind: preset.kind, baseUrl, key }, limit(), deps.fetchFn),
        };
      } catch (error) {
        return reply.code(502).send(failureOf(error));
      }
    },
  );

  api.get(
    '/api/settings/ai-uses',
    {
      config,
      schema: {
        tags,
        summary: 'Every place the farm may ask an AI, with the connection it asks',
        response: {
          200: Type.Array(
            Type.Object({
              use: Type.String(),
              needs: Type.Array(Type.Union([Type.Literal('text'), Type.Literal('images')])),
              connectionId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()], {
                description: 'Null while the use is not used and nothing leaves the farm for it.',
              }),
              extras: Type.Array(Type.String(), {
                description:
                  'What the use can send besides what it always needs, each only where the farm allows it: `file_name`, `product_names`, `confirmed_objects`.',
              }),
              sends: Type.Array(Type.String(), {
                description: 'The extras the farm allowed; empty while the use is not used.',
              }),
            }),
          ),
        },
      },
    },
    async () => {
      const [picked, sends] = await Promise.all([
        deps.connections.uses(),
        deps.connections.useSends(),
      ]);
      return AI_USES.map((use) => ({
        use: use.id,
        needs: [...use.needs],
        connectionId: picked.get(use.id) ?? null,
        extras: [...use.extras],
        sends: sends.get(use.id) ?? [],
      }));
    },
  );

  api.put(
    '/api/settings/ai-uses/:use',
    {
      config,
      schema: {
        tags,
        summary: 'Pick the connection a use asks, or none',
        params: Type.Object({ use: Type.String() }),
        body: Type.Object({
          connectionId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
          sends: Type.Optional(
            Type.Array(Type.String({ maxLength: 100 }), {
              maxItems: 100,
              description:
                'The extras of the use the farm allows it to send; left out, they stay as they were, and a use just picked sends only what it needs.',
            }),
          ),
        }),
        response: { 204: Type.Null(), 400: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const { use } = request.params;
      if (!isAiUseId(use)) return reply.code(404).send(fail('ai_use_not_found', 'No such AI use'));
      const asked = request.body.sends;
      const sends = asked === undefined ? undefined : useExtras(use, asked);
      if (sends === null) {
        return reply.code(400).send(fail('invalid_request', 'The use has no such extra to send'));
      }
      try {
        const { connectionId } = request.body;
        const another =
          use === 'commands' && (connectionId === null || !(await servesCommands(connectionId)));
        await deps.connections.setUse(use, connectionId, sends);
        if (another) await simpleCommands();
        return reply.code(204).send(null);
      } catch (error) {
        if (!(error instanceof AiConnectionError)) throw error;
        return error.code === 'not_found'
          ? reply.code(404).send(NotFound)
          : reply
              .code(409)
              .send(fail('ai_use_needs_images', 'This use needs a model that takes pictures'));
      }
    },
  );
}

/**
 * The AI part of colour suggestions: the connection the use picked, cut at the limit and when the
 * person goes away. Nothing is fetched while the use is not used. How the key fared is recorded as a
 * check would record it, so a rejected key is told of at once and a working one needs no check that
 * day.
 */
export function colourAi(deps: AiConnectionDeps): AskColourAi {
  return async (question, signal) => {
    const connection = await deps.connections.connectionFor('colour_suggestions');
    if (connection === null) return { state: 'not_used' };
    // The person gets the suggestions even when the key's state cannot be written.
    const record = (outcome: CheckOutcome) =>
      deps.keys
        .recordCheck(connection.id, outcome)
        .catch((error: unknown) => deps.onError(error, 'colour-suggestions'));
    try {
      const answer = await askForColours(
        textModelFor(connection.config, deps.fetchFn),
        question,
        AbortSignal.any([signal, AbortSignal.timeout(deps.limitMs)]),
      );
      await record({ ok: true });
      return { state: 'answered', connection: connection.name, answer };
    } catch (error) {
      const { reason } = failureOf(error);
      await record({ ok: false, failure: reason });
      return { state: 'failed', connection: connection.name, reason };
    }
  };
}

/**
 * Which part each unknown object of a file is, asked with only what the farm lets the use send. How
 * the key fared is recorded as a check would record it.
 */
export function partAi(deps: AiConnectionDeps): AskPartAi {
  return async (question, signal) => {
    const connection = await deps.connections.connectionFor('part_suggestions');
    if (connection === null) return { state: 'not_used' };
    // The person gets the hints even when the key's state cannot be written.
    const record = (outcome: CheckOutcome) =>
      deps.keys
        .recordCheck(connection.id, outcome)
        .catch((error: unknown) => deps.onError(error, 'part-suggestions'));
    try {
      const hints = await askForParts(
        textModelFor(connection.config, deps.fetchFn),
        question,
        connection.sends,
        AbortSignal.any([signal, AbortSignal.timeout(deps.limitMs)]),
      );
      await record({ ok: true });
      return { state: 'answered', connection: connection.name, hints };
    } catch (error) {
      const { reason } = failureOf(error);
      await record({ ok: false, failure: reason });
      return { state: 'failed', connection: connection.name, reason };
    }
  };
}

/** The name of the connection that serves a use; null while the use is not used. */
export function servingAi(
  connections: Pick<AiConnectionRepository, 'connectionFor'>,
  use: AiUseId,
): () => Promise<string | null> {
  return async () => (await connections.connectionFor(use))?.name ?? null;
}
