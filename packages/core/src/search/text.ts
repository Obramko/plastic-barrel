/**
 * How the quick search compares names (quick search spec 3). `SearchRepository` in the db package
 * follows the same rules in SQL; a test there holds the two together.
 */

/** How well a name matches: it starts with the text, has a word that does, or holds it inside. */
export const SEARCH_MATCHES = ['start', 'word', 'inside'] as const;
export type SearchMatch = (typeof SEARCH_MATCHES)[number];

/**
 * Letters people type in more than one way, and what each is compared as; pairs by position. The
 * multiplication sign and the Cyrillic «х» are both an x, so "×4", "x4" and "х4" are the same.
 */
export const FOLDED_FROM = '’ʼ‘´`×хґ';
export const FOLDED_TO = "'''''xxг";

const US = "qwertyuiop[]asdfghjkl;'zxcvbnm,.";
const UKRAINIAN = 'йцукенгшщзхїфівапролджєячсмитьбю';

/** A text as names are compared: case, kinds of apostrophe and runs of spaces set aside. */
export function foldText(text: string): string {
  return [...text.toLowerCase()]
    .map((letter) => {
      const at = FOLDED_FROM.indexOf(letter);
      return at < 0 ? letter : (FOLDED_TO[at] as string);
    })
    .join('')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** The words of a text, folded, each once. */
export function searchWords(text: string): string[] {
  const folded = foldText(text);
  return folded === '' ? [] : [...new Set(folded.split(' '))];
}

/**
 * What the same keys type on the other layout, Ukrainian or US, for a person who forgot to switch;
 * null when the text has no letters or has letters of both alphabets.
 */
export function otherLayout(text: string): string | null {
  const lower = text.toLowerCase();
  const latin = /[a-z]/u.test(lower);
  const cyrillic = /[а-яіїєґ]/u.test(lower);
  if (latin === cyrillic) return null;
  const [from, to] = latin ? [US, UKRAINIAN] : [UKRAINIAN, US];
  return [...lower].map((letter) => to[from.indexOf(letter)] ?? letter).join('');
}

/**
 * How a name matches the text, or null when it does not. Every word must be in the name or in
 * `aside`, a second text such as a plate's printer, and at least one in the name itself.
 */
export function matchOf(text: string, name: string, aside = ''): SearchMatch | null {
  const words = searchWords(text);
  const folded = foldText(name);
  const beside = foldText(aside);
  if (!words.some((word) => folded.includes(word))) return null;
  if (!words.every((word) => folded.includes(word) || beside.includes(word))) return null;
  if (folded.startsWith(foldText(text))) return 'start';
  return startsWord(folded, words[0] as string) ? 'word' : 'inside';
}

function startsWord(folded: string, word: string): boolean {
  for (let at = folded.indexOf(word); at >= 0; at = folded.indexOf(word, at + 1)) {
    if (at === 0 || !/[\p{L}\p{N}]/u.test(folded[at - 1] as string)) return true;
  }
  return false;
}
