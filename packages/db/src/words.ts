import { wordKey } from '@plastic-barrel/core';
import { CatalogRuleError } from './catalog-errors.ts';

/** Words beside a name as the farm keeps them: trimmed, without empty entries, repeats or the name. */
export function cleanWords(name: string, words: readonly string[]): string[] {
  const seen = new Set([wordKey(name)]);
  const kept: string[] = [];
  for (const word of words) {
    const key = wordKey(word);
    if (key === '' || seen.has(key)) continue;
    seen.add(key);
    kept.push(word.trim());
  }
  return kept;
}

/** Refuses with `name_taken` a word that an entry other than `ownId` has. */
export function wordsFreeOrThrow(
  entries: ReadonlyArray<{ id: string; name: string; words: readonly string[] }>,
  ownId: string | null,
  words: readonly string[],
): void {
  const taken = new Map<string, string>();
  for (const entry of entries) {
    if (entry.id === ownId) continue;
    for (const word of entry.words) taken.set(wordKey(word), entry.name);
  }
  for (const word of words) {
    const owner = taken.get(wordKey(word));
    if (owner !== undefined) {
      throw new CatalogRuleError('name_taken', `${word.trim()} is already a word of ${owner}`);
    }
  }
}

/** A text for a `like` pattern, its `%`, `_` and `\` taken as they are. */
export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (char) => `\\${char}`);
}
