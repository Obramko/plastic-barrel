import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  type AiColourPick,
  type NamedColour,
  parseHex,
  type SpoolmanDirectory,
  type SpoolmanFilament,
  type SuggestionSignal,
  suggestColours,
} from '@plastic-barrel/core';
import { CatalogRuleError, type ColourRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { DisplayName, ErrorBody } from '../schemas.ts';
import { NamedColourSchema, namedOut } from './colours.ts';

/** How the AI part of a suggestion went (colour suggestions spec, "When the AI fails"). */
export type ColourAiOutcome =
  | { state: 'not_used' }
  | { state: 'answered'; connection: string; picks: AiColourPick[] }
  | { state: 'failed'; connection: string; reason: string };

/**
 * Asks the AI connection that serves colour suggestions, if the farm picked one. It must give up by
 * itself within its limit and when `signal` aborts.
 */
export type AskColourAi = (
  colours: readonly NamedColour[],
  unnamed: readonly SpoolmanFilament[],
  signal: AbortSignal,
) => Promise<ColourAiOutcome>;

const Signal = Type.Object({
  source: Type.Union([Type.Literal('word'), Type.Literal('hex'), Type.Literal('ai')]),
  colourId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()], {
    description: 'The existing named colour the signal names; null for a new colour.',
  }),
  newColour: Type.Union([Type.String(), Type.Null()], {
    description: 'The key of the new colour the AI proposed; null for an existing colour.',
  }),
  word: Type.Union([Type.String(), Type.Null()], {
    description: 'For a word signal, the name or other name found in the filament name.',
  }),
});

const SuggestionsBody = Type.Object({
  rows: Type.Array(
    Type.Object({
      filamentId: Type.String(),
      suggestion: Type.Object({
        colourId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
        newColour: Type.Union([Type.String(), Type.Null()]),
      }),
      signals: Type.Array(Signal),
      ticked: Type.Boolean({
        description:
          'Two signals name the suggested existing colour. A new colour is never ticked.',
      }),
      allowedColourIds: Type.Array(Type.String({ format: 'uuid' }), {
        description:
          'The named colours the filament may join: those of its combination of colours, and empty ones.',
      }),
    }),
  ),
  newColours: Type.Array(
    Type.Object({
      key: Type.String(),
      name: Type.String(),
      hex: Type.Union([Type.String(), Type.Null()]),
      filamentIds: Type.Array(Type.String()),
    }),
    { description: 'Colours the AI proposed; nothing creates them until a person applies them.' },
  ),
  withoutSuggestion: Type.Array(
    Type.Object({
      filamentId: Type.String(),
      allowedColourIds: Type.Array(Type.String({ format: 'uuid' })),
    }),
    {
      description:
        'Filaments without a colour name that got no suggestion, with the named colours each may join, so a person can still pick one.',
    },
  ),
  ai: Type.Object({
    state: Type.Union([Type.Literal('not_used'), Type.Literal('answered'), Type.Literal('failed')]),
    connection: Type.Union([Type.String(), Type.Null()], {
      description: 'The name of the AI connection that was asked.',
    }),
    reason: Type.Union([Type.String(), Type.Null()], {
      description:
        'Why the AI did not answer: `timeout`, `rate_limited`, `key_rejected`, `refused`, `unreachable` or `bad_answer`.',
    }),
    serving: Type.Union([Type.String(), Type.Null()], {
      description:
        'The name of the AI connection that serves colour suggestions, asked or not; null while the use is not used. A client that asked without the AI shows from it that an AI answer may follow.',
    }),
  }),
});

const LinkResult = Type.Object({
  filamentId: Type.String(),
  ok: Type.Boolean(),
  colourId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
  code: Type.Union([Type.String(), Type.Null()], {
    description:
      'Why the link failed: `mixed_combination`, `name_taken`, `forbidden`, `not_found`, `unknown_filament`.',
  }),
  error: Type.Union([Type.String(), Type.Null()]),
});

function signalOut(signal: SuggestionSignal) {
  return {
    source: signal.source,
    colourId: 'colourId' in signal ? signal.colourId : null,
    newColour: 'newColour' in signal ? signal.newColour : null,
    word: signal.source === 'word' ? signal.word : null,
  };
}

/**
 * Suggests named colours for Spoolman filaments and applies the ones a person confirmed (colour
 * suggestions spec, "API"). Both need `filaments.map`; creating a colour also needs
 * `catalog.manage`.
 */
export function colourSuggestionRoutes(
  app: FastifyInstance,
  deps: {
    colours: ColourRepository;
    spoolman: SpoolmanDirectory;
    askAi?: AskColourAi;
    /** The name of the connection that serves colour suggestions, or null. */
    servingAi?: () => Promise<string | null>;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['filaments'];
  const map = { permission: 'filaments.map' } as const;
  const noList = fail('spoolman_unreachable', 'The farm has no list of Spoolman filaments');

  api.post(
    '/api/filaments/colour-suggestions',
    {
      config: map,
      schema: {
        tags,
        description:
          'Suggests a named colour for every Spoolman filament without one, from colour words in its name and the nearest hex. With `ai: true` it also asks the AI connection that serves colour suggestions, if the farm has one, and waits for it up to 60 s. Nothing changes until the links are applied.',
        body: Type.Object({ ai: Type.Boolean() }),
        response: { 200: SuggestionsBody, 503: ErrorBody },
      },
    },
    async (request, reply) => {
      const filaments = await deps.spoolman.filaments();
      if (filaments === null) return reply.code(503).send(noList);
      const colours = await deps.colours.listNamed();
      const byId = new Map(filaments.map((filament) => [filament.id, filament]));
      let outcome: ColourAiOutcome = { state: 'not_used' };
      if (request.body.ai && deps.askAi !== undefined) {
        const linked = new Set(colours.flatMap((colour) => colour.filamentIds));
        const unnamed = filaments.filter((filament) => !linked.has(filament.id));
        // The person went away when the answer closes before it was sent.
        const closed = new AbortController();
        reply.raw.once('close', () => {
          if (!reply.raw.writableFinished) closed.abort();
        });
        outcome = await deps.askAi(colours, unnamed, closed.signal);
      }
      const result = suggestColours({
        colours,
        filaments: byId,
        ai: outcome.state === 'answered' ? outcome.picks : null,
      });
      return {
        rows: result.rows.map((row) => ({
          filamentId: row.filamentId,
          suggestion: {
            colourId: 'colourId' in row.suggestion ? row.suggestion.colourId : null,
            newColour: 'newColour' in row.suggestion ? row.suggestion.newColour : null,
          },
          signals: row.signals.map(signalOut),
          ticked: row.ticked,
          allowedColourIds: row.allowedColourIds,
        })),
        newColours: result.newColours,
        withoutSuggestion: result.withoutSuggestion,
        ai: {
          state: outcome.state,
          connection: outcome.state === 'not_used' ? null : outcome.connection,
          reason: outcome.state === 'failed' ? outcome.reason : null,
          serving: deps.servingAi === undefined ? null : await deps.servingAi(),
        },
      };
    },
  );

  api.post(
    '/api/filaments/colour-links',
    {
      config: map,
      schema: {
        tags,
        description:
          'Applies colour links a person confirmed: creates each new colour once, then links each filament to its colour. Every link succeeds or fails on its own, with its reason; the rules of a single link apply. Creating a colour needs `catalog.manage`, otherwise its links fail with `forbidden`.',
        body: Type.Object({
          newColours: Type.Array(
            Type.Object({
              key: Type.String({ minLength: 1, maxLength: 100 }),
              name: DisplayName,
              hex: Type.Union([Type.String(), Type.Null()]),
            }),
            { maxItems: 500 },
          ),
          links: Type.Array(
            Type.Object({
              filamentId: Type.String({ minLength: 1, maxLength: 64 }),
              colourId: Type.Optional(Type.String({ format: 'uuid' })),
              newColour: Type.Optional(Type.String({ maxLength: 100 })),
            }),
            { maxItems: 2000 },
          ),
        }),
        response: {
          200: Type.Object({
            results: Type.Array(LinkResult),
            colours: Type.Array(NamedColourSchema, {
              description: 'Every named colour after the change.',
            }),
          }),
          503: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const filaments = await deps.spoolman.filaments();
      if (filaments === null) return reply.code(503).send(noList);
      const byId = new Map(filaments.map((filament) => [filament.id, filament]));
      const mayCreate = request.principal?.permissions.has('catalog.manage') === true;
      const created = new Map<string, { id: string } | CatalogRuleError | 'forbidden'>();
      const wanted = new Set(request.body.links.flatMap((link) => link.newColour ?? []));
      for (const colour of request.body.newColours) {
        if (!wanted.has(colour.key) || created.has(colour.key)) continue;
        if (!mayCreate) {
          created.set(colour.key, 'forbidden');
          continue;
        }
        try {
          const hex = colour.hex === null ? null : parseHex(colour.hex);
          created.set(colour.key, await deps.colours.createNamed({ name: colour.name, hex }));
        } catch (error) {
          if (!(error instanceof CatalogRuleError)) throw error;
          created.set(colour.key, error);
        }
      }
      const results = [];
      for (const link of request.body.links) {
        const target =
          link.colourId ??
          (link.newColour === undefined
            ? undefined
            : (created.get(link.newColour) ??
              new CatalogRuleError('not_found', `No new colour ${link.newColour} in the request`)));
        const failed = (code: string, error: string) => ({
          filamentId: link.filamentId,
          ok: false,
          colourId: null,
          code,
          error,
        });
        if (target === undefined) {
          results.push(failed('not_found', 'The link names no colour'));
        } else if (target === 'forbidden') {
          results.push(failed('forbidden', 'Only people who manage the catalog can add colours'));
        } else if (target instanceof CatalogRuleError) {
          results.push(failed(target.code, target.message));
        } else {
          const colourId = typeof target === 'string' ? target : target.id;
          try {
            await deps.colours.linkFilament(link.filamentId, colourId, byId);
            results.push({
              filamentId: link.filamentId,
              ok: true,
              colourId,
              code: null,
              error: null,
            });
          } catch (error) {
            if (!(error instanceof CatalogRuleError)) throw error;
            results.push(failed(error.code, error.message));
          }
        }
      }
      return { results, colours: (await deps.colours.listNamed()).map(namedOut) };
    },
  );
}
