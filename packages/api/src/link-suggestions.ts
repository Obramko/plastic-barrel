import type { LinkSuggestion, SpoolmanDirectory } from '@plastic-barrel/core';
import type { ColourRepository } from '@plastic-barrel/db';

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
