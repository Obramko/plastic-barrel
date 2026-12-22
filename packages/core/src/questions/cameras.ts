import { picturesNamed } from './format.ts';
import { standsIn } from './pictures.ts';

/** Printers whose cameras one answer shows. */
const CAMERAS_MAX = 2;

/** The printers whose names a text holds; of a name inside another, only the longer one. */
function namedIn<T extends { name: string }>(printers: readonly T[], text: string): T[] {
  let rest = text.toLowerCase();
  const found = new Set<T>();
  for (const printer of [...printers].sort((a, b) => b.name.length - a.name.length)) {
    const name = printer.name.toLowerCase();
    if (!standsIn(rest, name)) continue;
    found.add(printer);
    rest = rest.replaceAll(name, ' ');
  }
  return printers.filter((printer) => found.has(printer));
}

const SHOW = /^(?:show me|show|покажи|покажіть)\s+(.+?)[\s.!?]*$/iu;

/** Whose name follows "show me" in a question that says nothing else; null when it is another question. */
function shownName(question: string): string | null {
  return SHOW.exec(question.trim())?.[1]?.toLowerCase() ?? null;
}

/** Whether the question may be "show me" with the name of a printer, before their names are known. */
export function saysShow(question: string): boolean {
  return shownName(question) !== null;
}

/**
 * Whether the question is "show me" with the name of a printer and nothing else. Small models miss even
 * that wish, and it takes none to see it.
 */
export function asksForPrinter(printers: readonly { name: string }[], question: string): boolean {
  const asked = shownName(question);
  return printers.some(({ name }) => name.toLowerCase() === asked);
}

/**
 * The printers whose cameras an answer may show to a person who asks to see one: those the question
 * names, else the one it is asked about. `named` is false when no name is written as the farm writes
 * it, such as in another case or alphabet; the answer then picks from all of them.
 */
export function camerasFor<T extends { name: string }>(
  printers: readonly T[],
  question: string,
  subject: string | null,
): { offered: readonly T[]; named: boolean } {
  for (const text of [question, subject ?? '']) {
    const offered = namedIn(printers, text);
    if (offered.length > 0) return { offered, named: true };
  }
  return { offered: printers, named: false };
}

/**
 * The cameras to show, of those offered by their ids: what the answer asks for, else the only one the
 * question names, since a small model forgets the id or gives no answer at all.
 */
export function camerasAsked<T>(
  answer: string | null,
  offered: ReadonlyMap<string, T>,
  named: boolean,
): T[] {
  const ids = [...new Set(picturesNamed(answer ?? ''))].filter((id) => offered.has(id));
  const shown = ids.length === 0 && named && offered.size === 1 ? [...offered.keys()] : ids;
  return shown.slice(0, CAMERAS_MAX).map((id) => offered.get(id) as T);
}
