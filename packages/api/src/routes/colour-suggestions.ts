import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  type ColourAnswer,
  type ColourQuestion,
  type EffectSuggestion,
  effectiveSettings,
  parseHex,
  type SpoolmanDirectory,
  type SuggestionSignal,
  suggestColours,
  suggestEffects,
} from '@plastic-barrel/core';
import { CatalogRuleError, type ColourRepository, type EffectRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { goneAway } from '../gone-away.ts';
import { DisplayName, ErrorBody } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';
import { NamedColourSchema, namedOut } from './colours.ts';
import { EffectSchema, effectOut } from './filament-effects.ts';

/** How the AI part of a suggestion went (colour suggestions spec, "When the AI fails"). */
export type ColourAiOutcome =
  | { state: 'not_used' }
  | { state: 'answered'; connection: string; answer: ColourAnswer & { unchecked: number } }
  | { state: 'failed'; connection: string; reason: string };

/**
 * Asks the AI connection that serves colour suggestions, if the farm picked one. It must give up by
 * itself within its limit and when `signal` aborts.
 */
export type AskColourAi = (
  question: ColourQuestion,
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

const EffectTarget = {
  effectId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()], {
    description: 'An existing effect; null for a new one.',
  }),
  newEffect: Type.Union([Type.String(), Type.Null()], {
    description: 'The key of the new effect the AI proposed; null for an existing effect.',
  }),
};

const Effect = Type.Union(
  [
    Type.Object({
      suggestion: Type.Object(EffectTarget),
      signals: Type.Array(
        Type.Object({
          source: Type.Union([Type.Literal('word'), Type.Literal('ai')]),
          ...EffectTarget,
          word: Type.Union([Type.String(), Type.Null()], {
            description:
              'For a word signal, the name or other name of the effect found in the filament name.',
          }),
        }),
        { description: 'Everything found, signals that disagree with the suggestion included.' },
      ),
      certain: Type.Boolean({
        description: 'A word of the filament name found it and nothing names another effect.',
      }),
    }),
    Type.Null(),
  ],
  { description: 'The suggested effect; null when the filament is marked or nothing was found.' },
);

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
          'Everything the row would set is certain: two signals name the suggested existing colour, and a suggested effect is certain. A new colour or effect is never ticked.',
      }),
      effect: Effect,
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
      effect: Effect,
      ticked: Type.Boolean({ description: 'Its suggested effect is certain.' }),
    }),
    {
      description:
        'Filaments without a colour name that got no colour suggestion, with the named colours each may join, so a person can still pick one.',
    },
  ),
  coloured: Type.Array(
    Type.Object({
      filamentId: Type.String(),
      effect: Effect,
      ticked: Type.Boolean({ description: 'Its suggested effect is certain.' }),
    }),
    { description: 'Filaments with a colour name, not marked yet, where an effect was found.' },
  ),
  newEffects: Type.Array(Type.Object({ key: Type.String(), name: Type.String() }), {
    description: 'Effects the AI proposed; nothing creates them until a person applies them.',
  }),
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
    unchecked: Type.Integer({
      description:
        'How many filaments with a colour name the AI was to look at for effects and did not, because its requests about them failed or ran out of time.',
    }),
  }),
});

const LinkResult = Type.Object({
  filamentId: Type.String(),
  ok: Type.Boolean(),
  colourId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()], {
    description: 'The named colour the filament was linked to; null when it was not.',
  }),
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

function effectSuggestionOut(effect: EffectSuggestion | undefined) {
  if (effect === undefined) return null;
  const target = (from: { effectId: string } | { newEffect: string }) => ({
    effectId: 'effectId' in from ? from.effectId : null,
    newEffect: 'newEffect' in from ? from.newEffect : null,
  });
  return {
    suggestion: target(effect.suggestion),
    signals: effect.signals.map((signal) => ({
      source: signal.source,
      ...target(signal),
      word: signal.source === 'word' ? signal.word : null,
    })),
    certain: effect.certain,
  };
}

/**
 * Suggests named colours and effects for Spoolman filaments and applies the ones a person confirmed
 * (colour suggestions spec, "API"; filament effects spec, "Suggestions"). Both need `filaments.map`; creating a colour or an
 * effect also needs `catalog.manage`.
 */
export function colourSuggestionRoutes(
  app: FastifyInstance,
  deps: {
    colours: ColourRepository;
    effects: EffectRepository;
    settings: Pick<SettingsService, 'farm'>;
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
          'Suggests a named colour for every Spoolman filament without one, from colour words in its name and the nearest hex, and an effect for every filament nobody marked, from words in its name. With `ai: true` it also asks the AI connection that serves colour suggestions, if the farm has one, and waits for it up to 60 s; it sends the filaments that lack a colour name or a mark. Nothing changes until the links are applied.',
        body: Type.Object({ ai: Type.Boolean() }),
        response: { 200: SuggestionsBody, 503: ErrorBody },
      },
    },
    async (request, reply) => {
      const filaments = await deps.spoolman.filaments();
      if (filaments === null) return reply.code(503).send(noList);
      const colours = await deps.colours.listNamed();
      const effects = await deps.effects.list();
      const marks = await deps.effects.marks();
      const byId = new Map(filaments.map((filament) => [filament.id, filament]));
      let outcome: ColourAiOutcome = { state: 'not_used' };
      if (request.body.ai && deps.askAi !== undefined) {
        const knownColours = new Map(
          colours.flatMap(({ name, filamentIds }) => filamentIds.map((id) => [id, name] as const)),
        );
        outcome = await deps.askAi(
          {
            colours,
            effects,
            filaments: filaments.filter(({ id }) => !knownColours.has(id) || !marks.has(id)),
            knownColours,
            language: effectiveSettings(await deps.settings.farm(), {}).language,
          },
          goneAway(reply),
        );
      }
      const result = suggestColours({
        colours,
        filaments: byId,
        ai: outcome.state === 'answered' ? outcome.answer.colours : null,
      });
      const found = suggestEffects({
        effects,
        marks,
        filaments: byId,
        ai: outcome.state === 'answered' ? outcome.answer.effects : null,
      });
      const effectOf = (filamentId: string) =>
        effectSuggestionOut(found.byFilament.get(filamentId));
      const uncoloured = new Set(
        [...result.rows, ...result.withoutSuggestion].map((row) => row.filamentId),
      );
      return {
        rows: result.rows.map((row) => ({
          filamentId: row.filamentId,
          suggestion: {
            colourId: 'colourId' in row.suggestion ? row.suggestion.colourId : null,
            newColour: 'newColour' in row.suggestion ? row.suggestion.newColour : null,
          },
          signals: row.signals.map(signalOut),
          ticked: row.ticked && effectOf(row.filamentId)?.certain !== false,
          allowedColourIds: row.allowedColourIds,
          effect: effectOf(row.filamentId),
        })),
        newColours: result.newColours,
        withoutSuggestion: result.withoutSuggestion.map((row) => ({
          ...row,
          effect: effectOf(row.filamentId),
          ticked: effectOf(row.filamentId)?.certain === true,
        })),
        coloured: [...found.byFilament]
          .filter(([filamentId]) => !uncoloured.has(filamentId))
          .map(([filamentId, effect]) => ({
            filamentId,
            effect: effectSuggestionOut(effect),
            ticked: effect.certain,
          })),
        newEffects: found.newEffects,
        ai: {
          state: outcome.state,
          connection: outcome.state === 'not_used' ? null : outcome.connection,
          reason: outcome.state === 'failed' ? outcome.reason : null,
          serving: deps.servingAi === undefined ? null : await deps.servingAi(),
          unchecked: outcome.state === 'answered' ? outcome.answer.unchecked : 0,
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
          'Applies the colours and effects a person confirmed: creates each new colour and effect once, then gives each filament its colour and its effect. Every link succeeds or fails on its own, with its reason; the rules of a single link apply. A link sets the colour first, and no effect when the colour is refused. Creating a colour or an effect needs `catalog.manage`, otherwise its links fail with `forbidden`.',
        body: Type.Object({
          newColours: Type.Array(
            Type.Object({
              key: Type.String({ minLength: 1, maxLength: 100 }),
              name: DisplayName,
              hex: Type.Union([Type.String(), Type.Null()]),
            }),
            { maxItems: 500 },
          ),
          newEffects: Type.Optional(
            Type.Array(
              Type.Object({
                key: Type.String({ minLength: 1, maxLength: 100 }),
                name: DisplayName,
              }),
              { maxItems: 500 },
            ),
          ),
          links: Type.Array(
            Type.Object({
              filamentId: Type.String({ minLength: 1, maxLength: 64 }),
              colourId: Type.Optional(Type.String({ format: 'uuid' })),
              newColour: Type.Optional(Type.String({ maxLength: 100 })),
              effectId: Type.Optional(
                Type.Union([Type.String({ format: 'uuid' }), Type.Null()], {
                  description:
                    'The effect to give the filament; null calls it ordinary. A link without `effectId` and `newEffect` leaves its effect as it is.',
                }),
              ),
              newEffect: Type.Optional(Type.String({ maxLength: 100 })),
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
            effects: Type.Array(EffectSchema, {
              description: 'Every effect after the change.',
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
      const effects = new Set((await deps.effects.list()).map((effect) => effect.id));
      const createdEffects = new Map<string, string | CatalogRuleError>();
      /** The id of a new effect, made when the first link that wants it gets this far. */
      const createEffect = async (key: string): Promise<string> => {
        const wantedEffect = request.body.newEffects?.find((effect) => effect.key === key);
        let made = createdEffects.get(key);
        if (made === undefined) {
          try {
            if (wantedEffect === undefined) {
              throw new CatalogRuleError('not_found', `No new effect ${key} in the request`);
            }
            made = (await deps.effects.create({ name: wantedEffect.name })).id;
          } catch (error) {
            if (!(error instanceof CatalogRuleError)) throw error;
            made = error;
          }
          createdEffects.set(key, made);
        }
        if (made instanceof CatalogRuleError) throw made;
        return made;
      };
      const results = [];
      for (const link of request.body.links) {
        const target =
          link.colourId ??
          (link.newColour === undefined
            ? undefined
            : (created.get(link.newColour) ??
              new CatalogRuleError('not_found', `No new colour ${link.newColour} in the request`)));
        /** The colour the filament has got from this link. */
        let colourId: string | null = null;
        const failed = (code: string, error: string) => ({
          filamentId: link.filamentId,
          ok: false,
          colourId,
          code,
          error,
        });
        if (target === undefined && link.effectId === undefined && link.newEffect === undefined) {
          results.push(failed('not_found', 'The link names no colour and no effect'));
        } else if (target === 'forbidden' || (link.newEffect !== undefined && !mayCreate)) {
          results.push(
            failed('forbidden', 'Only people who manage the catalog can add colours and effects'),
          );
        } else if (target instanceof CatalogRuleError) {
          results.push(failed(target.code, target.message));
        } else if (link.effectId != null && !effects.has(link.effectId)) {
          results.push(failed('not_found', 'No such effect'));
        } else {
          try {
            if (target !== undefined) {
              const id = typeof target === 'string' ? target : target.id;
              await deps.colours.linkFilament(link.filamentId, id, byId);
              colourId = id;
            }
            if (link.newEffect !== undefined) {
              await deps.effects.mark(link.filamentId, await createEffect(link.newEffect), byId);
            } else if (link.effectId !== undefined) {
              await deps.effects.mark(link.filamentId, link.effectId, byId);
            }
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
      return {
        results,
        colours: (await deps.colours.listNamed()).map(namedOut),
        effects: (await deps.effects.list()).map(effectOut),
      };
    },
  );
}
