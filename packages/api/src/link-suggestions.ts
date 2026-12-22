import {
  effectName,
  type Language,
  type LinkSuggestion,
  type SpoolmanDirectory,
} from '@plastic-barrel/core';
import type { ColourRepository, EffectRepository } from '@plastic-barrel/db';

/** What proposing links reads. */
export interface LinkSuggestionDeps {
  colours: Pick<ColourRepository, 'linkSuggestions'>;
  spoolman: Pick<SpoolmanDirectory, 'filaments'>;
}

/**
 * The links proposed for every filament profile without any, by profile id, without the filaments
 * Spoolman no longer lists. While the farm has no list, every filament stays.
 */
export async function linkSuggestions(
  deps: LinkSuggestionDeps,
): Promise<Map<string, LinkSuggestion>> {
  const suggestions = await deps.colours.linkSuggestions();
  const filaments = suggestions.size === 0 ? null : await deps.spoolman.filaments();
  if (filaments === null) return suggestions;
  const listed = new Set(filaments.map((filament) => filament.id));
  return new Map(
    [...suggestions].flatMap(([id, suggestion]) => {
      const filamentIds = suggestion.filamentIds.filter((filamentId) => listed.has(filamentId));
      return filamentIds.length === 0 ? [] : [[id, { ...suggestion, filamentIds }] as const];
    }),
  );
}

/**
 * Spoolman filaments by name, for a client without their list: the maker and the name, with an
 * effect in brackets, or "Filament 12" for one the farm cannot name.
 */
export async function filamentNames(
  deps: {
    spoolman: LinkSuggestionDeps['spoolman'];
    effects: Pick<EffectRepository, 'list'>;
  },
  language: Language,
): Promise<(filamentId: string) => string> {
  const [filaments, effects] = await Promise.all([deps.spoolman.filaments(), deps.effects.list()]);
  return (filamentId) => {
    const filament = filaments?.find(({ id }) => id === filamentId);
    const name = [filament?.vendor, filament?.name].filter(Boolean).join(' ');
    if (name === '') return `${language === 'uk' ? 'Філамент' : 'Filament'} ${filamentId}`;
    const effect = effects.find((one) => one.filamentIds.includes(filamentId));
    return effect === undefined ? name : `${name} (${effectName(effect, language).toLowerCase()})`;
  };
}
