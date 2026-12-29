/** The little of XML that a slicer's project needs changed. The rest of it stays as it was written. */

const QUOTES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  '\n': '&#10;',
};
const encode = (text: string) => text.replace(/[&<>"\n]/g, (char) => QUOTES[char] as string);

export interface Tag {
  /** The opening tag. */
  open: string;
  inner: string;
  /** With both tags. */
  outer: string;
}

/** The elements called `name`, in order. They must not hold elements of the same name. */
export function* tags(xml: string, name: string): Generator<Tag> {
  const opening = new RegExp(`<${name}(?=[\\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>`, 'g');
  for (let found = opening.exec(xml); found !== null; found = opening.exec(xml)) {
    const [open] = found;
    if (open.endsWith('/>')) {
      yield { open, inner: '', outer: open };
      continue;
    }
    const start = opening.lastIndex;
    const end = xml.indexOf(`</${name}>`, start);
    if (end < 0) throw new RangeError(`<${name}> has no end`);
    opening.lastIndex = end + name.length + 3;
    yield {
      open,
      inner: xml.slice(start, end),
      outer: xml.slice(found.index, opening.lastIndex),
    };
  }
}

/** An attribute as it is written, or undefined. */
export function attribute({ open }: Pick<Tag, 'open'>, name: string): string | undefined {
  const found = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(open);
  return found?.[1] ?? found?.[2];
}

export const metadata = (values: Readonly<Record<string, string>>): string =>
  Object.entries(values)
    .map(([key, value]) => `<metadata key="${key}" value="${encode(value)}"/>`)
    .join('\n');
