import type { Language } from '../settings.ts';

/** One headed part of a page of the user documentation. */
export interface DocSection {
  /** The page's path in its language, such as `getting-started/spoolman`. */
  page: string;
  language: Language;
  /** The page's title. */
  title: string;
  /** The section's own heading; the title for the text before the first one. */
  heading: string;
  /** The heading's anchor on the site; null for the text before the first heading. */
  anchor: string | null;
  text: string;
  /** The screenshots in it, by their file below `docs/user/screenshots`, such as `en/farm.png`. */
  pictures?: { file: string; alt: string }[];
}

/**
 * The anchor of a heading as GitHub makes it: lower case, spaces to hyphens, punctuation dropped, letters
 * of every script kept. The documentation site builds its anchors by the same rule (`docs-site/src/slug.ts`).
 */
export function githubSlug(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
    .replace(/ /g, '-');
}

/** The page's title from its frontmatter, and the text below it. */
function frontmatter(markdown: string): { title: string; body: string } {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(markdown);
  const title = /^title: *(.*)$/m.exec(match?.[1] ?? '')?.[1] ?? '';
  return {
    title: title.replace(/^(["'])(.*)\1$/, '$2').trim(),
    body: markdown.slice(match?.[0].length ?? 0),
  };
}

/** Markdown without pictures and without the addresses of its links. */
function plain(text: string): string {
  return text.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
}

/** The screenshots a text shows. */
function screenshots(text: string): { file: string; alt: string }[] {
  return [...text.matchAll(/!\[([^\]]*)\]\([^)\s]*screenshots\/([^)\s]+)\)/g)].map(
    ([, alt = '', file = '']) => ({ file, alt }),
  );
}

/** Cuts a page into sections at its second and third level headings. Headings without text are left out. */
export function splitPage(
  markdown: string,
  { page, language }: { page: string; language: Language },
): DocSection[] {
  const { title, body } = frontmatter(markdown);
  const sections: DocSection[] = [];
  const seen = new Map<string, number>();
  let heading = title;
  let anchor: string | null = null;
  let lines: string[] = [];
  let fence = false;
  const close = () => {
    const text = plain(lines.join('\n')).trim();
    const pictures = screenshots(lines.join('\n'));
    if (text !== '') {
      const shown = pictures.length === 0 ? {} : { pictures };
      sections.push({ page, language, title, heading, anchor, text, ...shown });
    }
    lines = [];
  };
  for (const line of body.split('\n')) {
    if (/^\s*```/.test(line)) fence = !fence;
    const match = fence ? null : /^(#{1,3}) (.*)/.exec(line);
    if (match === null) {
      lines.push(line);
      continue;
    }
    close();
    heading = plain(match[2] ?? '')
      .replace(/[*`]/g, '')
      .trim();
    if (match[1] === '#') {
      anchor = null;
      continue;
    }
    const slug = githubSlug(heading);
    const before = seen.get(slug) ?? 0;
    seen.set(slug, before + 1);
    anchor = before === 0 ? slug : `${slug}-${before}`;
  }
  close();
  return sections;
}

/** Letters a word keeps in the search, so that its endings do not matter ("котушка", "котушки"). */
const STEM = 5;

function words(text: string, letters = STEM): string[] {
  const found =
    text
      .toLowerCase()
      .replace(/['’ʼ]/g, '')
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  return found.filter((word) => word.length > 1).map((word) => word.slice(0, letters));
}

/** Shorter for names and colours, which are short words themselves ("чорний", "чорного"). */
const NAME_STEM = 4;

/** How much a word says when `holding` of `all` texts hold it: the rarer, the more. */
function rarity(holding: number, all: number): number {
  return Math.log(1 + (all - holding + 0.5) / (holding + 0.5));
}

/** How well each of `lines` fits the words of `search`, whatever the endings of both; 0 for not at all. */
export function wordScores(lines: readonly string[], search: string): number[] {
  const held = lines.map((text) => new Set(words(text, NAME_STEM)));
  const wanted = [...new Set(words(search, NAME_STEM))].map((word) => {
    const holding = held.filter((of) => of.has(word)).length;
    return { word, weight: rarity(holding, lines.length) };
  });
  return held.map((of) =>
    wanted.reduce((sum, { word, weight }) => sum + (of.has(word) ? weight : 0), 0),
  );
}

const HEADING_WEIGHT = 4;
const TITLE_WEIGHT = 3;
const K1 = 1.2;
const B = 0.75;
/** Added to every section's length, so that a section of one line does not win by being short. */
const LENGTH_FLOOR = 20;

interface Indexed {
  section: DocSection;
  counts: Map<string, number>;
  length: number;
}

const indexes = new WeakMap<readonly DocSection[], Indexed[]>();

function indexed(sections: readonly DocSection[]): Indexed[] {
  const known = indexes.get(sections);
  if (known !== undefined) return known;
  const made = sections.map((section) => {
    const counts = new Map<string, number>();
    const add = (text: string, weight: number) => {
      for (const word of words(text)) counts.set(word, (counts.get(word) ?? 0) + weight);
    };
    add(section.text, 1);
    add(section.heading, HEADING_WEIGHT);
    add(section.title, TITLE_WEIGHT);
    return { section, counts, length: words(section.text).length + LENGTH_FLOOR };
  });
  indexes.set(sections, made);
  return made;
}

/** The words of a question itself; headings such as "How a spool is shown" hold them too. */
const QUESTION_WORDS = new Set(
  words('як що шо де чи це тут мені можна треба робити how what where do does can the is it to my'),
);

/** The sections that fit `query` best (BM25 over cut words), best first; none when no word is known. */
export function searchSections(
  sections: readonly DocSection[],
  query: string,
  limit = 6,
): DocSection[] {
  const index = indexed(sections);
  const average = index.reduce((sum, entry) => sum + entry.length, 0) / Math.max(1, index.length);
  const asked = [...new Set(words(query))].filter((word) => !QUESTION_WORDS.has(word));
  const wanted = asked.map((word) => {
    const holding = index.filter((entry) => entry.counts.has(word)).length;
    return { word, weight: rarity(holding, index.length) };
  });
  return index
    .map((entry) => {
      let score = 0;
      for (const { word, weight } of wanted) {
        const count = entry.counts.get(word) ?? 0;
        score +=
          (weight * count * (K1 + 1)) / (count + K1 * (1 - B + (B * entry.length) / average));
      }
      return { section: entry.section, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((entry) => entry.section);
}
