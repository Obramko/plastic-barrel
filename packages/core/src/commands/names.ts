import { foldText } from '../search/text.ts';

/** A thing a person named: their words for it, and the farm's names a model offers for them. */
export interface Named {
  words: string;
  names: string[];
}

/** What a name stands for at the farm: one thing, several that fit alike, or nothing. */
export type NameMatch<T> =
  | { kind: 'one'; item: T }
  /** The ones a model picked come first. */
  | { kind: 'several'; items: T[] }
  | { kind: 'none'; closest: T[] };

/** How many of the closest names are offered when nothing fits. */
const CLOSEST_MAX = 6;

/** The shortest start two Ukrainian words must share, and the longest endings they may differ in. */
const STEM_MIN = 3;
const ENDING_MAX = 3;

function wordsOf(text: string): string[] {
  return foldText(text).match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** Whether two folded words are forms of one word: "handles" and "handle", "держаків" and "держак". */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  if (/\d/.test(a) || /\d/.test(b)) return false;
  let shared = 0;
  while (shared < a.length && a[shared] === b[shared]) shared += 1;
  const shorter = Math.min(a.length, b.length);
  const endings = Math.max(a.length, b.length) - shared;
  if (shared < STEM_MIN || endings > ENDING_MAX) return false;
  // English adds an ending; Ukrainian also changes the last letters.
  const ukrainian = /\p{Script=Cyrillic}/u.test(a) && /\p{Script=Cyrillic}/u.test(b);
  return ukrainian ? shared >= shorter * 0.6 : shared === shorter && endings <= 2;
}

/**
 * The farm's thing a person means. Their own words decide: the exact name first, then a name they
 * cover whole, then every name they fit. A model's pick only orders those, so its being sure never
 * hides that two names fit; it decides alone only when the words fit none, as "тигр" for "Tiger".
 */
export function matchNames<T>(
  named: Named,
  items: readonly T[],
  nameOf: (item: T) => string,
): NameMatch<T> {
  const said = wordsOf(named.words);
  const offered = named.names.map(foldText);
  const rank = (item: T) => {
    const at = offered.indexOf(foldText(nameOf(item)));
    return at < 0 ? offered.length : at;
  };
  const found = (fit: T[]): NameMatch<T> | null => {
    if (fit.length === 0) return null;
    if (fit.length === 1) return { kind: 'one', item: fit[0] as T };
    return { kind: 'several', items: fit.toSorted((a, b) => rank(a) - rank(b)) };
  };
  const covers = (item: T) =>
    said.length > 0 &&
    said.every((word) => wordsOf(nameOf(item)).some((other) => sameWord(word, other)));
  const covered = items.filter(covers);
  return (
    found(items.filter((item) => foldText(nameOf(item)) === foldText(named.words))) ??
    found(
      covered.filter((item) =>
        wordsOf(nameOf(item)).every((word) => said.some((other) => sameWord(word, other))),
      ),
    ) ??
    found(covered) ??
    found(items.filter((item) => rank(item) < offered.length)) ?? {
      kind: 'none',
      closest: items
        .map((item) => ({
          item,
          shared: said.filter((word) =>
            wordsOf(nameOf(item)).some((other) => sameWord(word, other)),
          ).length,
        }))
        .filter(({ shared }) => shared > 0)
        .toSorted((a, b) => b.shared - a.shared)
        .slice(0, CLOSEST_MAX)
        .map(({ item }) => item),
    }
  );
}

/** Whether every word of `words` is a form of a word in `text`. */
export function saysWords(text: string, words: string): boolean {
  const said = wordsOf(text);
  const asked = wordsOf(words);
  return asked.length > 0 && asked.every((word) => said.some((other) => sameWord(word, other)));
}

/** Whether a name has a word of the text. */
export function sharesWord(text: string, name: string): boolean {
  const said = wordsOf(text);
  return wordsOf(name).some((word) => said.some((other) => sameWord(word, other)));
}

/** Whether a person wrote this number in digits, "1 200" included, and not only in words. */
export function numberWritten(text: string, value: number): boolean {
  const joined = text.replace(/(?<=\d)[\s,.](?=\d{3}(?!\d))/gu, '');
  return (joined.match(/\d+/g) ?? []).some((digits) => Number(digits) === value);
}
