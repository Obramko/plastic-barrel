/**
 * Keeps every colour of the web app in the design tokens (`packages/web/src/styles/tokens.css`).
 * What may stay raw is listed in `exceptions.ts`; the rule is in `docs/design/style-guide.md`.
 *
 * Usage:
 *   node tools/raw-colours/check.ts
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type ColourException, EXCEPTIONS } from './exceptions.ts';

const WEB = 'packages/web';
const TOKENS = `${WEB}/src/styles/tokens.css`;
/** Files that cannot read a token, so each colour in them must be the value of one. */
const COPIES = [`${WEB}/index.html`, `${WEB}/public/manifest.webmanifest`];

const NAMES = 'white|black|gray|grey|red|orange|yellow|green|blue|purple|pink|brown';
const HUES = 'slate|zinc|neutral|stone|amber|lime|emerald|teal|cyan|sky|indigo|violet|fuchsia|rose';
const UTILITIES =
  'bg|text|border|ring|outline|fill|stroke|from|via|to|divide|decoration|accent|caret';
const PROPERTIES =
  'fill|stroke|color|background|background-?color|border|border-?color|outline|outline-?color';

const COLOUR = new RegExp(
  [
    /(?<![\w&])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w])/.source,
    /(?<![a-z0-9-])(?:rgba?|hsla?|hsb|hwb|lab|lch|oklab|oklch)\([^)]*\)/.source,
    `(?<![\\w-])(?:${UTILITIES})-(?:${NAMES}|${HUES})(?:-\\d{2,3})?(?![\\w-])`,
    `(?<=(?:${PROPERTIES})\\s*[:=]\\s*\\{?['"]?)(?:${NAMES})(?![\\w-])`,
  ].join('|'),
  'gi',
);

const COMMENT = /^\s*(?:\/\/|\/\*|\*|\{\/\*)/;

export interface RawColour {
  line: number;
  colour: string;
}

export interface SourceFile {
  path: string;
  text: string;
}

/** Every raw colour outside comment lines; a hex colour comes back in lower case. */
export function findRawColours(text: string): RawColour[] {
  const found: RawColour[] = [];
  text.split('\n').forEach((lineText, index) => {
    if (COMMENT.test(lineText)) return;
    for (const [match] of lineText.matchAll(COLOUR)) {
      found.push({ line: index + 1, colour: match.startsWith('#') ? match.toLowerCase() : match });
    }
  });
  return found;
}

/** The hex values of the `--color-*` tokens, in lower case. */
export function tokenColours(tokensCss: string): Set<string> {
  const values = tokensCss.matchAll(/--color-[\w-]+:\s*(#[0-9a-f]{3,8})\b/gi);
  return new Set([...values].map(([, value]) => (value as string).toLowerCase()));
}

export function checkFiles(
  files: { sources: SourceFile[]; copies: SourceFile[]; tokens: Set<string> },
  exceptions: ColourException[],
): string[] {
  const problems: string[] = [];
  const unused = new Set(
    exceptions.flatMap(({ file, colours }) => colours.map((colour) => `${file} ${colour}`)),
  );
  for (const { path, text } of files.sources) {
    for (const { line, colour } of findRawColours(text)) {
      const key = `${path} ${colour}`;
      const allowed = exceptions.some(
        (exception) => exception.file === path && exception.colours.includes(colour),
      );
      if (allowed) unused.delete(key);
      else problems.push(`${path}:${line}: raw colour ${colour}; use a token`);
    }
  }
  for (const key of unused) {
    const [file, ...colour] = key.split(' ');
    problems.push(`${file}: the exception for ${colour.join(' ')} is not used; remove it`);
  }
  for (const { path, text } of files.copies) {
    for (const { line, colour } of findRawColours(text)) {
      if (!files.tokens.has(colour)) {
        problems.push(`${path}:${line}: ${colour} is the value of no token`);
      }
    }
  }
  return problems;
}

function sourcePaths(root: string): string[] {
  return readdirSync(join(root, WEB, 'src'), { recursive: true, encoding: 'utf8' })
    .map((path) => `${WEB}/src/${path}`)
    .filter(
      (path) =>
        /\.(?:ts|tsx|css)$/.test(path) &&
        !/\.test\.tsx?$/.test(path) &&
        !path.startsWith(`${WEB}/src/test/`) &&
        path !== TOKENS,
    )
    .sort();
}

function main(): number {
  const root = relative(process.cwd(), fileURLToPath(new URL('../..', import.meta.url))) || '.';
  const read = (path: string): SourceFile => ({
    path,
    text: readFileSync(join(root, path), 'utf8'),
  });
  const problems = checkFiles(
    {
      sources: sourcePaths(root).map(read),
      copies: COPIES.map(read),
      tokens: tokenColours(read(TOKENS).text),
    },
    EXCEPTIONS,
  );
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) console.error('See "Colours" in docs/design/style-guide.md.');
  return problems.length === 0 ? 0 : 1;
}

if (import.meta.main) {
  process.exitCode = main();
}
