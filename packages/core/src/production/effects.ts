import type { Language } from '../settings.ts';

/** A rule's word for filaments without an effect, and the mark of one a person called ordinary. */
export const ORDINARY = 'ordinary';

/** The effects every farm starts with (filament effects spec, "The list of effects"). */
export const BUILTIN_EFFECTS = {
  matte: { en: 'Matte', uk: 'Матовий' },
  silk: { en: 'Silk', uk: 'Шовковий' },
  transparent: { en: 'Transparent', uk: 'Прозорий' },
  glitter: { en: 'Glitter', uk: 'З блискітками' },
  glow: { en: 'Glow', uk: 'Світний' },
  neon: { en: 'Neon', uk: 'Неоновий' },
  metallic: { en: 'Metallic', uk: 'Металік' },
  wood: { en: 'Wood', uk: 'Дерев’яний' },
  marble: { en: 'Marble', uk: 'Мармуровий' },
  chameleon: { en: 'Chameleon', uk: 'Хамелеон' },
  pearl: { en: 'Pearl', uk: 'Перламутровий' },
  thermochromic: { en: 'Thermochromic', uk: 'Термохромний' },
} as const satisfies Record<string, Record<Language, string>>;
export type BuiltinEffect = keyof typeof BUILTIN_EFFECTS;

/** What a filament has besides its colour, such as matte or glow. */
export interface FilamentEffect {
  id: string;
  /** Which built-in effect it is; null for one a person added. */
  builtin: BuiltinEffect | null;
  /** The name a person gave; null shows the built-in name in the reader's language. */
  name: string | null;
  /** Other words that mean this effect; suggestions look for them in filament names. */
  otherNames: string[];
  /** Its Spoolman filaments. */
  filamentIds: string[];
}

/**
 * What a person said about filaments, by filament id: an effect id or {@link ORDINARY}. A filament
 * without an entry is not marked, which rules read as ordinary.
 */
export type EffectMarks = ReadonlyMap<string, string>;

export function effectName(
  effect: Pick<FilamentEffect, 'builtin' | 'name'>,
  language: Language,
): string {
  return effect.name ?? (effect.builtin === null ? '' : BUILTIN_EFFECTS[effect.builtin][language]);
}

/** A word as words are compared: trimmed, in lower case, with one kind of apostrophe. */
export function wordKey(word: string): string {
  return word.trim().toLocaleLowerCase().replace(/[’ʼ`]/g, "'");
}

/** Every word of an effect, each once without regard to case: its name or built-in names first. */
export function effectWords(
  effect: Pick<FilamentEffect, 'builtin' | 'name' | 'otherNames'>,
): string[] {
  const words = new Map<string, string>();
  for (const word of [effectName(effect, 'en'), effectName(effect, 'uk'), ...effect.otherNames]) {
    const key = wordKey(word);
    if (word !== '' && !words.has(key)) words.set(key, word);
  }
  return [...words.values()];
}

/** "Orange · Glow"; the colour alone without an effect. */
export function colourWithEffect(colour: string, effect: string | null): string {
  return effect === null ? colour : `${colour} · ${effect}`;
}
