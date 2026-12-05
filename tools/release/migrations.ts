/**
 * The "Database migrations" section of a release's notes: the migrations the release adds over the
 * previous one, each with the first sentence of its comment, read from the migration list
 * `packages/db/src/migrations.ts` at both tags.
 *
 * `node tools/release/migrations.ts <previous tag or -> <tag>` prints the section; `-` for the first
 * release. It runs `git` in the repository, so both tags must be fetched.
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const LIST = 'packages/db/src/migrations.ts';
const NAME = /^ {2}'(\d{4}-[a-z0-9-]+)':/gm;

/** The migration names of the list, in its order. */
export function migrationNames(list: string): string[] {
  return [...list.matchAll(NAME)].map((match) => match[1] as string);
}

/** The first sentence of the comment just above `up`, else of the file's first; null without one. */
export function firstSentence(source: string): string | null {
  const comment =
    /\/\*\*((?:(?!\*\/)[\s\S])*)\*\/\s*export async function up\b/.exec(source)?.[1] ??
    /\/\*\*((?:(?!\*\/)[\s\S])*)\*\//.exec(source)?.[1];
  if (comment === undefined) return null;
  const text = comment
    .split('\n')
    .map((line) => line.replace(/^\s*\*\s?/, '').trim())
    .join(' ')
    // A plan item number, such as (12.4bm), means nothing outside the project.
    .replace(/\s*\(\d+\.\d+[a-z]*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const end = /[.!?](\s|$)/.exec(text);
  return end === null ? text : text.slice(0, end.index + 1);
}

export interface MigrationNotesInput {
  /** The migration list at the previous release; null for the first release. */
  before: string | null;
  /** The migration list at this release. */
  after: string;
  /** The source of one migration at this release, by name. */
  read: (name: string) => string;
  /** Where the docs say how to back up, upgrade and roll back. */
  docs: string;
}

export function migrationNotes({ before, after, read, docs }: MigrationNotesInput): string {
  const now = migrationNames(after);
  const lines = ['## Database migrations', ''];
  const upgrade = `Back up the farm before you upgrade: an older release does not start on a migrated database, so going back means restoring that backup. [Upgrading](${docs}) has the commands.`;
  if (before === null) {
    lines.push(
      `The first release. Its database has ${now.length} migrations, up to \`${now.at(-1)}\`; they run when the server starts.`,
    );
    return `${lines.join('\n')}\n`;
  }
  const known = new Set(migrationNames(before));
  const added = now.filter((name) => !known.has(name));
  if (added.length === 0) {
    lines.push('This release changes nothing in the database.');
    return `${lines.join('\n')}\n`;
  }
  const count = added.length === 1 ? '1 migration' : `${added.length} migrations`;
  lines.push(`This release adds ${count}, which run when the server starts. ${upgrade}`, '');
  for (const name of added) {
    const sentence = firstSentence(read(name));
    lines.push(sentence === null ? `- \`${name}\`` : `- \`${name}\`: ${sentence}`);
  }
  return `${lines.join('\n')}\n`;
}

function show(ref: string, path: string): string {
  return execFileSync('git', ['show', `${ref}:${path}`], { encoding: 'utf8' });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [previous, tag] = process.argv.slice(2);
  if (previous === undefined || tag === undefined) {
    console.error('Usage: node tools/release/migrations.ts <previous tag or -> <tag>');
    process.exit(2);
  }
  const repository = process.env.GITHUB_REPOSITORY ?? 'Obramko/plastic-barrel';
  process.stdout.write(
    migrationNotes({
      before: previous === '-' ? null : show(previous, LIST),
      after: show(tag, LIST),
      read: (name) => show(tag, `packages/db/src/migrations/${name}.ts`),
      docs: `https://github.com/${repository}/blob/${tag}/docs/user/en/running-the-server/docker-compose.md#upgrading`,
    }),
  );
}
