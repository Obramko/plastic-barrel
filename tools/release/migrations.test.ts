import { describe, expect, it } from 'vitest';
import { firstSentence, migrationNames, migrationNotes } from './migrations.ts';

const list = (...names: string[]) => `export const MIGRATIONS: Record<string, Migration> = {
${names.map((name) => `  '${name}': m${name.slice(0, 4)},`).join('\n')}
};`;

const scratchingPost = `import { type Kysely, sql } from 'kysely';

/**
 * Where each scratching post stands: a room and a wall. Kept from this migration on;
 * posts before it stand nowhere.
 */
export async function up(db: Kysely<unknown>): Promise<void> {}
`;

describe('migrationNames', () => {
  it('reads the names of the migration list in its order', () => {
    expect(migrationNames(list('0001-printers', '0002-cat-toys'))).toEqual([
      '0001-printers',
      '0002-cat-toys',
    ]);
  });
});

describe('firstSentence', () => {
  it('takes the first sentence of the comment on up', () => {
    expect(firstSentence(scratchingPost)).toBe(
      'Where each scratching post stands: a room and a wall.',
    );
  });

  it('falls back on the first comment of the file, and leaves out plan item numbers', () => {
    const bells = `import { sql } from 'kysely';

/**
 * Every cat toy gets a bell (12.4zz): one per toy. The old column goes.
 */

const SIZES = ['small', 'large'];

export async function up(db) {}
`;
    expect(firstSentence(bells)).toBe('Every cat toy gets a bell: one per toy.');
  });

  it('gives null for a migration without a comment', () => {
    expect(firstSentence('export async function up(db) {}')).toBeNull();
  });
});

describe('migrationNotes', () => {
  const read = (name: string) => (name === '0003-scratching-posts' ? scratchingPost : '');

  it('lists the migrations a release adds, each with what it does', () => {
    const notes = migrationNotes({
      before: list('0001-printers', '0002-cat-toys'),
      after: list('0001-printers', '0002-cat-toys', '0003-scratching-posts', '0004-bells'),
      read,
      docs: 'https://docs.example.cat/upgrading',
    });
    expect(notes).toContain('## Database migrations');
    expect(notes).toContain('This release adds 2 migrations');
    expect(notes).toContain(
      '- `0003-scratching-posts`: Where each scratching post stands: a room and a wall.',
    );
    expect(notes).toContain('- `0004-bells`\n');
    expect(notes).toContain('https://docs.example.cat/upgrading');
  });

  it('says so when a release changes nothing in the database', () => {
    const same = list('0001-printers');
    expect(migrationNotes({ before: same, after: same, read, docs: 'x' })).toContain(
      'This release changes nothing in the database.',
    );
  });

  it('counts the migrations of the first release instead of listing them', () => {
    const notes = migrationNotes({
      before: null,
      after: list('0001-printers', '0002-cat-toys'),
      read,
      docs: 'x',
    });
    expect(notes).toContain('2 migrations, up to `0002-cat-toys`');
    expect(notes).not.toContain('- `0001-printers`');
  });
});
