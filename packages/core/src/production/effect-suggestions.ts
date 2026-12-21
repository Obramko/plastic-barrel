import { wordAt } from './colour-suggestions.ts';
import {
  type EffectMarks,
  effectWords,
  type FilamentEffect,
  ORDINARY_NAMES,
  wordKey,
} from './effects.ts';
import type { SpoolmanFilament } from './spoolman.ts';

/** What made the farm suggest an effect for a filament (filament effects spec, "Suggestions"). */
export type EffectSignal =
  | { source: 'word'; effectId: string; word: string }
  | { source: 'ai'; effectId: string }
  /** The AI proposed an effect the farm does not have yet; `newEffect` is its key. */
  | { source: 'ai'; newEffect: string };

/** An effect an AI connection named for a filament, as its answer gives it. */
export interface AiEffectPick {
  filamentId: string;
  /** The effect's name: an existing one, or the name of a new effect. */
  effect: string;
  /** Whether the AI marked the effect as new. An unknown name not marked new is dropped. */
  isNew: boolean;
}

export interface EffectSuggestion {
  suggestion: { effectId: string } | { newEffect: string };
  /** Every signal for the filament, those that disagree with the suggestion included. */
  signals: EffectSignal[];
  /** Whether a word found it and nothing names another effect. */
  certain: boolean;
}

export interface EffectSuggestions {
  /** By filament id; a filament where nothing was found has no entry. */
  byFilament: Map<string, EffectSuggestion>;
  /** Effects the AI proposed; rows refer to them by key. */
  newEffects: { key: string; name: string }[];
}

/** One signal per effect whose word is in the name, in the order the words stand there. */
function wordSignals(name: string, effects: readonly FilamentEffect[]) {
  const text = wordKey(name);
  return effects
    .flatMap((effect) => {
      const found = effectWords(effect)
        .map((word) => ({ word, at: wordAt(text, wordKey(word)) }))
        .filter(({ at }) => at >= 0)
        .sort((a, b) => a.at - b.at || b.word.length - a.word.length)[0];
      return found === undefined ? [] : [{ effect, ...found }];
    })
    .sort((a, b) => a.at - b.at || b.word.length - a.word.length)
    .map(({ effect, word }) => ({ source: 'word' as const, effectId: effect.id, word }));
}

/**
 * Suggests an effect for every Spoolman filament nobody marked yet, from words in its name and, when
 * given, an AI connection's picks. Of two words the first in the name counts, and a word wins over
 * the AI.
 */
export function suggestEffects(input: {
  effects: readonly FilamentEffect[];
  marks: EffectMarks;
  filaments: ReadonlyMap<string, SpoolmanFilament>;
  ai: readonly AiEffectPick[] | null;
}): EffectSuggestions {
  const byWord = new Map<string, string>();
  for (const effect of input.effects) {
    for (const word of effectWords(effect)) byWord.set(wordKey(word), effect.id);
  }
  const newEffects = new Map<string, { key: string; name: string }>();
  const picked = new Map<string, EffectSignal>();
  for (const pick of input.ai ?? []) {
    if (!input.filaments.has(pick.filamentId) || input.marks.has(pick.filamentId)) continue;
    const key = wordKey(pick.effect);
    if (key === '' || ORDINARY_NAMES.some((name) => wordKey(name) === key)) continue;
    const effectId = byWord.get(key);
    if (effectId !== undefined) picked.set(pick.filamentId, { source: 'ai', effectId });
    else if (pick.isNew) {
      if (!newEffects.has(key)) newEffects.set(key, { key, name: pick.effect.trim() });
      picked.set(pick.filamentId, { source: 'ai', newEffect: key });
    }
  }

  const byFilament = new Map<string, EffectSuggestion>();
  for (const filament of input.filaments.values()) {
    if (input.marks.has(filament.id)) continue;
    const words = wordSignals(filament.name, input.effects);
    const ai = picked.get(filament.id);
    const [word] = words;
    if (word !== undefined) {
      const agrees = ai === undefined || ('effectId' in ai && ai.effectId === word.effectId);
      byFilament.set(filament.id, {
        suggestion: { effectId: word.effectId },
        signals: ai === undefined ? words : [...words, ai],
        certain: words.length === 1 && agrees,
      });
    } else if (ai !== undefined) {
      byFilament.set(filament.id, {
        suggestion: 'effectId' in ai ? { effectId: ai.effectId } : { newEffect: ai.newEffect },
        signals: [ai],
        certain: false,
      });
    }
  }
  return { byFilament, newEffects: [...newEffects.values()] };
}
