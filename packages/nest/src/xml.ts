/**
 * Just enough XML for the files slicers write. Elements are cut out as text, so what is copied stays as it was, and a
 * mesh of a hundred megabytes is not turned into objects.
 */

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

const decode = (text: string) =>
  text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, decimal, name) =>
    name ? (ENTITIES[name] ?? all) : String.fromCodePoint(Number.parseInt(hex ?? decimal, hex ? 16 : 10)),
  );

export const encode = (text: string) =>
  text.replace(/[&<>"\n]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\n': '&#10;' })[c]!);

export interface Element {
  attributes: Record<string, string>;
  /** Between the tags. */
  inner: string;
  /** With the tags. */
  outer: string;
}

/** The elements called `name`, in order. They must not hold elements of the same name. */
export function* elements(xml: string, name: string): Generator<Element> {
  const open = new RegExp(`<${name}(?=[\\s/>])((?:[^>"']|"[^"]*"|'[^']*')*)>`, 'g');
  for (let tag = open.exec(xml); tag; tag = open.exec(xml)) {
    const attributes: Record<string, string> = {};
    for (const [, key, double, single] of tag[1]!.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      attributes[key!] = decode(double ?? single!);
    }
    const start = open.lastIndex;
    if (tag[1]!.endsWith('/')) {
      yield { attributes, inner: '', outer: tag[0] };
      continue;
    }
    const end = xml.indexOf(`</${name}>`, start);
    if (end < 0) throw new SyntaxError(`<${name}> has no end`);
    open.lastIndex = end + name.length + 3;
    yield { attributes, inner: xml.slice(start, end), outer: xml.slice(tag.index, open.lastIndex) };
  }
}

/** Three numbers of every `<tag a="1" b="2" c="3"/>`, one after another. */
export function triples(xml: string, tag: string, names: readonly [string, string, string]): Float64Array {
  const found = new Float64Array(3 * (xml.split(`<${tag} `).length - 1));
  const usual = new RegExp(`<${tag} ${names.map((name) => `${name}="([^"]*)"`).join(' ')}`, 'g');
  let n = 0;
  for (let m = usual.exec(xml); m; m = usual.exec(xml)) for (let i = 1; i < 4; i++) found[n++] = Number(m[i]);
  if (n === found.length) return found;
  n = 0; // another order of the attributes
  for (const { attributes } of elements(xml, tag)) {
    for (const name of names) found[n++] = Number(attributes[name] ?? Number.NaN);
  }
  return found.subarray(0, n);
}
