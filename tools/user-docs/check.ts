/**
 * Checks the user documentation in docs/user: every English page has a Ukrainian twin whose
 * `translates` stamp is the git blob id of the English page as it is now, every page has a title
 * and a description, relative links point at files that exist, pages show the shots of their own
 * language, and the shot list and the PNG files match. See the user documentation spec,
 * docs/superpowers/specs/2026-11-15-user-docs-design.md, section 5.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, posix, relative, sep } from 'node:path';

export type Finding = { level: 'error' | 'warning'; file: string; message: string };

/** A shot larger than this gets a warning. */
export const SHOT_SIZE_LIMIT = 400 * 1024;

/** SHA-1 of `blob <length>\0<bytes>`, the id `git hash-object` prints for these bytes. */
export function gitBlobId(bytes: Uint8Array): string {
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

type FrontMatter = Partial<Record<'title' | 'description' | 'translates', string>>;

/** The `key: value` lines between the first two `---` lines, or null when the page has none. */
export function frontMatter(text: string): FrontMatter | null {
  const lines = text.split(/\r?\n/);
  if (lines[0] !== '---') return null;
  const end = lines.indexOf('---', 1);
  if (end === -1) return null;
  const fields: FrontMatter = {};
  for (const line of lines.slice(1, end)) {
    const match = /^(title|description|translates):\s*(.*?)\s*$/.exec(line);
    if (match?.[1] && match[2]) {
      fields[match[1] as keyof FrontMatter] = match[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  }
  return fields;
}

/** Link targets of `[..](..)`, `![..](..)` and `[..]: ..` outside code fences and inline code. */
export function linkTargets(text: string): string[] {
  const targets: string[] = [];
  let fence: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (fence === null) fence = marker[0] as string;
      else if (marker[0] === fence) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const prose = line.replace(/(`+)[^`]*?\1/g, '');
    for (const match of prose.matchAll(/\]\(\s*(<[^>]*>|[^)\s]+)/g)) {
      targets.push((match[1] as string).replace(/^<(.*)>$/, '$1'));
    }
    const definition = /^\s{0,3}\[[^\]]+\]:\s*(<[^>]*>|\S+)/.exec(prose)?.[1];
    if (definition) targets.push(definition.replace(/^<(.*)>$/, '$1'));
  }
  return targets;
}

function isExternal(target: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//');
}

/** The English page a Ukrainian page translates, both relative to the docs root. */
function englishTwin(ukPage: string): string {
  return ukPage === 'uk/README.md' ? 'README.md' : `en/${ukPage.slice('uk/'.length)}`;
}

function ukrainianTwin(enPage: string): string {
  return enPage === 'README.md' ? 'uk/README.md' : `uk/${enPage.slice('en/'.length)}`;
}

async function filesUnder(root: string, dir: string, extension: string): Promise<string[]> {
  if (!existsSync(join(root, dir))) return [];
  const entries = await readdir(join(root, dir), { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(extension))
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort();
}

async function pages(root: string): Promise<{ english: string[]; ukrainian: string[] }> {
  const english = await filesUnder(root, 'en', '.md');
  if (existsSync(join(root, 'README.md'))) english.unshift('README.md');
  return { english, ukrainian: await filesUnder(root, 'uk', '.md') };
}

/**
 * The releases a releases page lists. Its two languages are written together for each release
 * (tools/release/notes.ts), so they are compared by their releases and have no stamp.
 */
function releasesOf(text: string): string {
  return [...text.matchAll(/^## (.+)$/gm)].map((match) => match[1]).join(', ');
}

async function checkPage(root: string, page: string, ukrainian: boolean): Promise<Finding[]> {
  const findings: Finding[] = [];
  const error = (message: string) => findings.push({ level: 'error', file: page, message });
  const text = await readFile(join(root, page), 'utf8');

  const fields = frontMatter(text);
  if (fields === null) {
    error('has no front matter (a block between two --- lines with title and description)');
  } else {
    for (const key of ['title', 'description'] as const) {
      if (!fields[key]) error(`has no ${key} in its front matter`);
    }
  }

  if (ukrainian) {
    const twin = englishTwin(page);
    if (!existsSync(join(root, twin))) {
      error(`has no English page ${twin}`);
    } else if (page === 'uk/releases.md') {
      const english = releasesOf(await readFile(join(root, twin), 'utf8'));
      if (english !== releasesOf(text)) error(`does not list the releases of ${twin}: ${english}`);
    } else if (fields !== null) {
      const now = gitBlobId(await readFile(join(root, twin)));
      if (!fields.translates) {
        error(`has no translates stamp; run pnpm docs:user --stamp docs/user/${page}`);
      } else if (fields.translates !== now) {
        error(
          `translates ${fields.translates}, but ${twin} is now ${now}; ` +
            `see what changed with git diff ${fields.translates} ${now}, update the translation, ` +
            `then run pnpm docs:user --stamp docs/user/${page}`,
        );
      }
    }
  } else if (!existsSync(join(root, ukrainianTwin(page)))) {
    error(`has no Ukrainian page ${ukrainianTwin(page)}`);
  }

  const otherLanguage = ukrainian ? 'screenshots/en/' : 'screenshots/uk/';
  for (const target of linkTargets(text)) {
    if (isExternal(target) || target.startsWith('#') || target.startsWith('/')) continue;
    const file = decodeURI(target.replace(/[?#].*$/, ''));
    if (file === '') continue;
    const resolved = posix.normalize(posix.join(posix.dirname(page), file));
    if (resolved.startsWith(otherLanguage)) {
      error(`shows ${target}, an image from ${otherLanguage}; use the one in its own language`);
    }
    if (!existsSync(join(root, resolved))) error(`links ${target}, which does not exist`);
  }
  return findings;
}

async function checkShots(root: string, shots: readonly string[]): Promise<Finding[]> {
  const findings: Finding[] = [];
  const known = new Set(shots);
  for (const language of ['en', 'uk']) {
    for (const name of shots) {
      const file = `screenshots/${language}/${name}.png`;
      if (!existsSync(join(root, file))) {
        findings.push({
          level: 'error',
          file,
          message: `is missing; take it with pnpm docs:screenshots --only ${name}`,
        });
      }
    }
    for (const file of await filesUnder(root, `screenshots/${language}`, '.png')) {
      const name = file.slice(`screenshots/${language}/`.length, -'.png'.length);
      if (!known.has(name)) {
        findings.push({
          level: 'error',
          file,
          message: 'is not in tools/doc-screenshots/shots.ts; add the shot or delete the file',
        });
      } else if ((await stat(join(root, file))).size > SHOT_SIZE_LIMIT) {
        findings.push({
          level: 'warning',
          file,
          message: `is over ${SHOT_SIZE_LIMIT / 1024} KB; crop the shot to the part that matters`,
        });
      }
    }
  }
  return findings;
}

/**
 * Checks the tree under `root` (docs/user). `shots` is the list of shot names, or null to skip the
 * rules about screenshot files.
 */
export async function checkUserDocs(
  root: string,
  options: { shots: readonly string[] | null },
): Promise<Finding[]> {
  const { english, ukrainian } = await pages(root);
  const findings: Finding[] = [];
  for (const page of english) findings.push(...(await checkPage(root, page, false)));
  for (const page of ukrainian) findings.push(...(await checkPage(root, page, true)));
  if (options.shots !== null) findings.push(...(await checkShots(root, options.shots)));
  return findings;
}

/**
 * Writes the blob id of the English page that `ukFile` translates into its `translates` field and
 * returns the id. `ukFile` is a path to a page under a `uk/` directory of the docs root.
 */
export async function stampTranslation(ukFile: string): Promise<string> {
  const normalized = ukFile.split(sep).join('/');
  const at = normalized.lastIndexOf('/uk/');
  if (at === -1) throw new Error(`${ukFile} is not a Ukrainian page: it is not under uk/`);
  const root = normalized.slice(0, at);
  const english = join(root, englishTwin(normalized.slice(at + 1)));
  if (!existsSync(english)) throw new Error(`${ukFile} has no English page ${english}`);
  const id = gitBlobId(await readFile(english));

  const text = await readFile(ukFile, 'utf8');
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const end = lines[0] === '---' ? lines.indexOf('---', 1) : -1;
  if (end === -1) throw new Error(`${ukFile} has no front matter`);
  const stamp = `translates: ${id}`;
  const existing = lines.findIndex((line, index) => index < end && line.startsWith('translates:'));
  if (existing === -1) lines.splice(end, 0, stamp);
  else lines[existing] = stamp;
  await writeFile(ukFile, lines.join(newline));
  return id;
}

/** The docs root of this repository. */
export const userDocsRoot = join(dirname(dirname(import.meta.dirname)), 'docs', 'user');
