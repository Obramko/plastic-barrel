/** Words of an answer that look the same. `path` is an address on this server, never the model's own. */
export interface AnswerSpan {
  text: string;
  bold: boolean;
  path: string | null;
}

/** A screenshot of the documentation, or a picture the farm keeps, by its address on this server. */
export interface AnswerPicture {
  path: string;
  alt: string;
  /** Its size, or null for a picture of the farm, which keeps none. */
  width: number | null;
  height: number | null;
}

/** A line of an answer, or a picture between its lines. Nothing else can be shown. */
export type AnswerPart =
  | { kind: 'paragraph' | 'heading' | 'bullet'; spans: AnswerSpan[] }
  | { kind: 'step'; number: number; spans: AnswerSpan[] }
  | { kind: 'picture'; picture: AnswerPicture };

/** What an answer may link to and show, by the ids the prompt gave the model. */
export interface Offered {
  /** Sections of the documentation (`D1`) and pages of the app (`A1`), with their addresses. */
  links: ReadonlyMap<string, string>;
  /** Pictures of the documentation and of the farm's plates and parts (`P1`). */
  pictures: ReadonlyMap<string, AnswerPicture>;
}

export const NOTHING_OFFERED: Offered = { links: new Map(), pictures: new Map() };

export interface FormattedAnswer {
  parts: AnswerPart[];
  /** The same as plain text, without the pictures. */
  text: string;
}

/** Pictures in one answer. */
const PICTURES_MAX = 2;

/** Also without a scheme, as a chat makes a link of those too: `www.`, `t.me/`, `site.example/page`. */
const ADDRESS =
  /(?:https?:\/\/|(?<![\p{L}\d])(?:www\.|tg:)|(?<![\p{L}\d.@/-])(?:[a-z0-9-]+\.)+[a-z]{2,}\/)[^\s<>()`"'«»]*/giu;

/** An address without the punctuation of the sentence around it. */
function bare(address: string): string {
  return address.replace(/[.,;:!?…]+$/, '');
}

/** The addresses a text holds. */
export function addressesIn(text: string): string[] {
  return [...text.matchAll(ADDRESS)].map(([address]) => bare(address));
}

/** One letter with its look, so that what is cut out of a line cuts through words and links alike. */
interface Letter {
  letter: string;
  bold: boolean;
  path: string | null;
}

const LINK = /!?\[([^\]\n]*)\]\(([^)\s]*)\)/g;
/** `[D1]` or `(D1, F2)`: where the model says a thing is from. */
const CITED = /\s*[[(](?:[AFDP]\d+(?:,\s*)?)+[\])]/g;

/** The words of a line with the marks taken out of them. */
function letters(line: string, links: Offered['links']): Letter[] {
  const tidy = line
    .replace(/`/g, '')
    // The bold of a link goes around it, so that the marks never cross.
    .replace(/\[\*\*([^\]*]+)\*\*\]\(([^)\s]*)\)/g, '**[$1]($2)**')
    .replace(/(^|[\s(«"])\*([^\s*][^*]*)\*(?=[\s.,;:!?)»"]|$)/g, '$1$2');
  const pieces = tidy.split('**');
  const closed = pieces.length % 2 === 1;
  return pieces.flatMap((piece, i) => {
    const bold = closed && i % 2 === 1;
    const made: Letter[] = [];
    const add = (text: string, path: string | null) => {
      for (const letter of text.split('')) made.push({ letter, bold, path });
    };
    let from = 0;
    for (const link of piece.matchAll(LINK)) {
      add(piece.slice(from, link.index).replace(CITED, ''), null);
      add(link[1] ?? '', links.get(link[2] ?? '') ?? null);
      from = link.index + link[0].length;
    }
    add(piece.slice(from).replace(CITED, ''), null);
    return made;
  });
}

/** The line as it is shown: no address but those in `keep`, single spaces, letters of one look together. */
function spansOf(line: string, links: Offered['links'], keep: ReadonlySet<string>): AnswerSpan[] {
  let shown = letters(line, links);
  const whole = shown.map(({ letter }) => letter).join('');
  const dropped = [...whole.matchAll(ADDRESS)].filter(([address]) => !keep.has(bare(address)));
  shown = shown.filter(
    (_, i) => !dropped.some(({ index, 0: { length } }) => i >= index && i < index + length),
  );
  const isSpace = (at: Letter | undefined) => at === undefined || /\s/.test(at.letter);
  shown = shown.filter((at, i) => !isSpace(at) || !isSpace(shown[i - 1]));
  if (isSpace(shown.at(-1))) shown.pop();
  const spans: AnswerSpan[] = [];
  for (const { letter, bold, path } of shown) {
    const last = spans.at(-1);
    if (last !== undefined && last.bold === bold && last.path === path) last.text += letter;
    else spans.push({ text: letter, bold, path });
  }
  return spans;
}

/** The lines of an answer. A small model writes a line break as the letters `\n`, or all steps in a row. */
function linesOf(text: string): string[] {
  return text
    .replace(/\\n|<br\s*\/?>/g, '\n')
    .split('\n')
    .flatMap((line) => {
      const steps: string[] = [];
      let rest = line;
      for (let number = 1; ; number += 1) {
        const at = rest.search(new RegExp(`(?<=^|\\s)${number}[.)]\\s`));
        if (at < 0) break;
        steps.push(rest.slice(0, at));
        rest = rest.slice(at);
      }
      return steps.length < 2 ? [line] : [...steps, rest];
    })
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

const PICTURE = /!?\[[^\]\n]*\]\((P\d+)\)|!?\[\s*(P\d+)\s*\]|^(P\d+)$/g;

/** The ids of the pictures a text asks for, in order. */
export function picturesNamed(text: string): string[] {
  return linesOf(text).flatMap((line) =>
    [...line.matchAll(PICTURE)].map((ids) => ids.slice(1).find((id) => id !== undefined) ?? ''),
  );
}

/**
 * Reads the few marks an answer may have: `## ` a heading, `1. ` a step, `- ` a bullet, `**` bold,
 * `[words](D1)` a link and `[P1]` a picture. The model's text is not trusted: a link and a picture
 * exist only for an id in `offered`, an address of the model's own is dropped, and whatever else it
 * writes is words. Marks that make no sense leave plain paragraphs.
 */
export function formatAnswer(
  text: string,
  offered: Offered,
  keep: ReadonlySet<string> = new Set(),
): FormattedAnswer {
  const parts: AnswerPart[] = [];
  const pictures = new Set<string>();
  let step = 0;
  let inList = false;
  for (const line of linesOf(text)) {
    const named: string[] = [];
    const words = line.replace(PICTURE, (_, ...ids: (string | undefined)[]) => {
      named.push(ids.slice(0, 3).find((id) => id !== undefined) ?? '');
      return '';
    });
    const [, mark = '', said = ''] =
      /^(#{1,6}(?:\s+|$)|\d{1,2}[.)]\s+|[-*•]\s+)?(.*)$/.exec(words) ?? [];
    const heading = mark.startsWith('#');
    const spans = spansOf(heading ? said.replace(/\*\*/g, '') : said, offered.links, keep);
    if (spans.length > 0) {
      if (/^\d/.test(mark)) {
        // A list of ones counts up, and a list goes on after a note between its steps.
        step = Number.parseInt(mark, 10) === 1 && !inList ? 1 : step + 1;
        inList = true;
        parts.push({ kind: 'step', number: step, spans });
      } else {
        inList = false;
        if (heading) step = 0;
        parts.push({ kind: heading ? 'heading' : mark === '' ? 'paragraph' : 'bullet', spans });
      }
    }
    for (const id of named) {
      const picture = offered.pictures.get(id);
      if (picture === undefined || pictures.has(id) || pictures.size === PICTURES_MAX) continue;
      pictures.add(id);
      parts.push({ kind: 'picture', picture });
    }
  }
  return {
    parts,
    text: textLines(parts)
      .map(({ before, line }) => `${before}${wordsOf(line)}`)
      .join(''),
  };
}

/** The words of a line of an answer. */
export function wordsOf(part: AnswerPart): string {
  return part.kind === 'picture' ? '' : part.spans.map(({ text }) => text).join('');
}

/**
 * The lines of an answer for a place that shows only text, each with what goes before its words: the
 * line breaks, and the number of a step or the dash of a bullet.
 */
export function textLines(
  parts: readonly AnswerPart[],
): { before: string; line: Exclude<AnswerPart, { kind: 'picture' }> }[] {
  let above: AnswerPart['kind'] | null = null;
  return parts.flatMap((line) => {
    if (line.kind === 'picture') return [];
    const together = above === 'heading' || (line.kind === above && line.kind !== 'paragraph');
    const space = above === null ? '' : together ? '\n' : '\n\n';
    const mark = line.kind === 'step' ? `${line.number}. ` : line.kind === 'bullet' ? '- ' : '';
    above = line.kind;
    return [{ before: space + mark, line }];
  });
}
