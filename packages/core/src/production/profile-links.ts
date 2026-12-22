import { materialKey } from './filament-maps.ts';

/** A filament profile as another one's links are proposed from it. */
export interface LinkCandidate {
  id: string;
  name: string;
  printerProfileId: string;
  material: string;
  filamentIds: string[];
  createdAt: Date;
}

/** The links proposed for a profile without any, and the profile they come from. */
export interface LinkSuggestion {
  from: { id: string; name: string };
  filamentIds: string[];
}

/** Two names less alike than this belong to different filaments, as "Tabby Matte" and "Tabby Silk". */
const ALIKE = 0.6;

/** Words of a preset's name that say when or for what nozzle it was made, not what filament it is. */
const NOISE = new Set(
  [
    'mm nozzle',
    'january february march april may june july august september october november december',
    'jan feb mar apr jun jul aug sep sept oct nov dec',
    'січень лютий березень квітень травень червень липень серпень вересень жовтень листопад грудень',
    'січня лютого березня квітня травня червня липня серпня вересня жовтня листопада грудня',
  ].flatMap((words) => words.split(' ')),
);

function wordsOf(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function tellingWords(name: string, material: string): Set<string> {
  const materialWords = new Set(wordsOf(material));
  return new Set(
    wordsOf(name).filter(
      (word) => !/^\p{N}/u.test(word) && !NOISE.has(word) && !materialWords.has(word),
    ),
  );
}

/**
 * How alike the names of two profiles of one material are, from 0 to 1: twice the words in common
 * over the words of both, without dates, nozzle sizes and the material. Names with no word left are
 * alike.
 */
export function nameLikeness(a: string, b: string, material: string): number {
  const left = tellingWords(a, material);
  const right = tellingWords(b, material);
  if (left.size === 0 && right.size === 0) return 1;
  const common = [...left].filter((word) => right.has(word)).length;
  return (2 * common) / (left.size + right.size);
}

/**
 * The links to propose for a filament profile that has none: those of the profile with the closest
 * name for the same printer profile and material, the newest of equally close ones. Null when no
 * linked profile is close enough. A person confirms them; the farm never links by itself.
 */
export function suggestLinks(
  profile: Omit<LinkCandidate, 'filamentIds'>,
  candidates: readonly LinkCandidate[],
): LinkSuggestion | null {
  const best = candidates
    .filter(
      (other) =>
        other.id !== profile.id &&
        other.filamentIds.length > 0 &&
        other.printerProfileId === profile.printerProfileId &&
        materialKey(other.material) === materialKey(profile.material),
    )
    .map((other) => ({ other, likeness: nameLikeness(profile.name, other.name, profile.material) }))
    .filter(({ likeness }) => likeness >= ALIKE)
    .toSorted(
      (a, b) =>
        b.likeness - a.likeness || b.other.createdAt.getTime() - a.other.createdAt.getTime(),
    )[0]?.other;
  return best === undefined
    ? null
    : { from: { id: best.id, name: best.name }, filamentIds: best.filamentIds };
}

/**
 * What saving the link of a profile without any links: the whole proposal when it holds the loaded
 * filament, else that filament alone; nothing while the loaded filament is not known.
 */
export function linksToSave(
  loaded: string | null,
  suggestion: Pick<LinkSuggestion, 'filamentIds'> | null,
): string[] {
  if (loaded === null) return [];
  return suggestion?.filamentIds.includes(loaded) ? suggestion.filamentIds : [loaded];
}
