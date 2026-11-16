import { transliterate } from './transliterate.ts';

/** The tokens a path template may hold (spec 3.1). */
export const PATH_TOKENS = [
  'plate',
  'version',
  'profile',
  'customer',
  'product',
  'material',
  'date',
] as const;

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it finds.
const CONTROL = /[\u0000-\u001f\u007f]/g;

/**
 * A token's value made safe for one path segment (R6): control characters go, then leading dots,
 * spaces and slashes, then `/` and `\` become `-`, and the rest is trimmed. Empty is left empty
 * here; `cleanToken` gives `_` for it.
 */
function cleanSegment(value: string): string {
  return value
    .replace(CONTROL, '')
    .replace(/^[.\s/\\]+/, '')
    .replace(/[/\\]/g, '-')
    .trim();
}

/** A token's value cleaned for a path (R6); an empty value becomes `_`. */
export function cleanToken(value: string): string {
  return cleanSegment(value) || '_';
}

/** Whether a value leaves something after cleaning, as a folder name must. */
export function cleansToSomething(value: string): boolean {
  return cleanSegment(value) !== '';
}

/** Whether every folder of a path is a name: not empty, not `.` or `..`. */
function segmentsAreNames(path: string): boolean {
  return path.split('/').every((segment) => segment.trim() !== '' && !/^\.+$/.test(segment.trim()));
}

/**
 * Whether a template gives a path (spec 3.1): only known tokens, no backslash or control
 * character, and every folder it makes has a name.
 */
export function checkPathTemplate(template: string): boolean {
  if (template.includes('\\') || new RegExp(CONTROL.source).test(template)) return false;
  let unknown = false;
  const filled = template.replace(/\{([^}]*)\}/g, (_, name: string) => {
    if (!(PATH_TOKENS as readonly string[]).includes(name)) unknown = true;
    return 'x';
  });
  if (unknown || /[{}]/.test(filled)) return false;
  return segmentsAreNames(filled);
}

/**
 * Whether a prefix can go in front of every path (spec 3.1): empty, or folders with no leading
 * `/`, no `..`, no empty folder, no backslash and no control characters. One trailing `/` is fine.
 */
export function checkPathPrefix(prefix: string): boolean {
  if (prefix === '') return true;
  if (prefix.startsWith('/') || prefix.includes('\\')) return false;
  if (new RegExp(CONTROL.source).test(prefix)) return false;
  return segmentsAreNames(prefix.endsWith('/') ? prefix.slice(0, -1) : prefix);
}

/** The values of a version's path tokens (M2b spec 3.1), before cleaning. */
export interface PathTokens {
  plate: string;
  version: number;
  profile: string;
  customer: string;
  product: string;
  material: string;
  date: string;
}

/** The day in a time zone, as `YYYY-MM-DD`. */
function dayIn(at: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/**
 * The token values of a version (M2b spec 3.1): `{customer}` is the one customer of every product
 * whose BOM has a part the plate yields, `{product}` the one product whose BOM has every part it
 * yields, each else the shared folder; `{material}` joins the slots' materials with `+`, each once.
 */
export function pathTokens(input: {
  plateName: string;
  versionNumber: number;
  versionCreatedAt: Date;
  timeZone: string;
  profileName: string;
  slotMaterials: string[];
  /** Products whose BOM has a part the plate yields, with their customer's name. */
  products: Array<{ name: string; customerName: string | null; partIds: string[] }>;
  yieldedPartIds: string[];
  sharedFolderName: string;
}): PathTokens {
  const yielded = new Set(input.yieldedPartIds);
  const touching = input.products.filter((product) =>
    product.partIds.some((id) => yielded.has(id)),
  );
  const customers = new Set(touching.map((product) => product.customerName));
  const onlyCustomer = customers.size === 1 ? [...customers][0] : undefined;
  const whole = touching.filter((product) =>
    input.yieldedPartIds.every((id) => product.partIds.includes(id)),
  );
  return {
    plate: input.plateName,
    version: input.versionNumber,
    profile: input.profileName,
    customer: onlyCustomer ?? input.sharedFolderName,
    product:
      whole.length === 1 ? (whole[0]?.name ?? input.sharedFolderName) : input.sharedFolderName,
    material: [...new Set(input.slotMaterials.map((material) => material.trim()))]
      .filter((material) => material !== '')
      .join('+'),
    date: dayIn(input.versionCreatedAt, input.timeZone),
  };
}

/** Whether a template names the version, so two versions of a plate get two paths. */
export function templateHasVersion(template: string): boolean {
  return template.includes('{version}');
}

/**
 * The path of a version's file under the printer's `gcodes` root, without `.gcode` (M2b spec 3.1):
 * the token values cleaned (R6) and put into the template, after the prefix with a `/` between;
 * a printer without UTF-8 in file names gets the whole path transliterated.
 */
export function printerPath(
  template: string,
  prefix: string,
  tokens: PathTokens,
  utf8: boolean,
): string {
  const filled = template.replace(/\{([a-z]+)\}/g, (match, name: string) =>
    name in tokens ? cleanToken(String(tokens[name as keyof PathTokens])) : match,
  );
  const lead = prefix === '' || prefix.endsWith('/') ? prefix : `${prefix}/`;
  const path = `${lead}${filled}`;
  return utf8 ? path : transliterate(path);
}

/**
 * The path of a one-off file under the printer's `gcodes` root (plain printing 6.1): the prefix, the
 * one-off folder and the file's own name, each cleaned as a token is (R6), with `.gcode` unless the
 * name is a binary G-code file. A printer without UTF-8 in file names gets the path transliterated.
 */
export function oneOffPath(
  prefix: string,
  folderName: string,
  fileName: string,
  utf8: boolean,
): string {
  const binary = /\.bgcode$/i.test(fileName);
  const stem = fileName.replace(/\.(bgcode|gcode)$/i, '');
  const lead = prefix === '' || prefix.endsWith('/') ? prefix : `${prefix}/`;
  const path = `${lead}${cleanToken(folderName)}/${cleanToken(stem)}${binary ? '.bgcode' : '.gcode'}`;
  return utf8 ? path : transliterate(path);
}
