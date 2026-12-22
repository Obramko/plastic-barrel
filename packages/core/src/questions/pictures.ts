import { wordScores } from './sections.ts';

/** A picture the farm keeps of a plate or a part. */
export interface FarmPicture {
  /** Its address on this server. */
  path: string;
  /** What it shows, as the model reads it. */
  about: string;
  /** What it shows, as people read it: a name, so that it fits every language. */
  alt: string;
  /** The names that stand together on a line of the facts when they tell of this thing. */
  names: readonly string[];
}

/** Pictures of the farm one answer may choose from. */
const OFFERED_MAX = 20;

/** Whether the line holds the name as whole words. */
export function standsIn(line: string, name: string): boolean {
  const isWord = (letter: string | undefined) => letter !== undefined && /[\p{L}\d]/u.test(letter);
  for (let at = line.indexOf(name); at >= 0; at = line.indexOf(name, at + 1)) {
    if (!isWord(line[at - 1]) && !isWord(line[at + name.length])) return true;
  }
  return false;
}

/**
 * The pictures of what the facts tell of. The facts hold only what the person may read, so nothing
 * else gets a picture, and the model learns no name it does not have. Things on the lines that hold
 * the question's words come first, and `max` cuts the rest.
 */
export function picturesFor(
  pictures: readonly FarmPicture[],
  facts: readonly string[],
  search: string,
  max = OFFERED_MAX,
): FarmPicture[] {
  const lines = facts.flatMap((text) => text.split('\n'));
  const scores = wordScores(lines, search);
  const offered = new Map<string, { picture: FarmPicture; score: number }>();
  for (const picture of pictures) {
    if (offered.has(picture.path)) continue;
    const on = lines.flatMap((line, i) =>
      picture.names.every((name) => standsIn(line, name)) ? [scores[i] ?? 0] : [],
    );
    if (on.length > 0) offered.set(picture.path, { picture, score: Math.max(...on) });
  }
  return [...offered.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .map(({ picture }) => picture);
}
