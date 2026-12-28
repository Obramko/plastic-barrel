import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CatalogRuleError } from './catalog-errors.ts';
import { PartRepository } from './parts.ts';
import {
  createTestDatabase,
  createTestFiles,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';

let test: TestDatabase;
let storage: TestFiles;
let parts: PartRepository;

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  parts = new PartRepository(test.db, storage.files);
});

afterAll(async () => {
  await storage?.remove();
  await test?.drop();
});

/** The error code a rejected promise carries. */
async function codeOf(work: Promise<unknown>): Promise<string | undefined> {
  try {
    await work;
  } catch (error) {
    if (error instanceof CatalogRuleError) return error.code;
    throw error;
  }
  return undefined;
}

/** Puts the part on a product's BOM line with raw SQL; the product repository comes later. */
async function onBomLine(partId: string): Promise<void> {
  const { rows } = await sql<{ id: string }>`
    insert into products (name) values ('Cat wand toy') returning id`.execute(test.db);
  await sql`insert into bom_lines (product_id, part_id, quantity)
    values (${rows[0]?.id}, ${partId}, 1)`.execute(test.db);
}

describe('PartRepository', () => {
  it('a new part has one unnamed role', async () => {
    const handle = await parts.create('Handle');
    expect(handle).toEqual({
      id: expect.any(String),
      name: 'Handle',
      archived: false,
      imageId: null,
      roles: [{ id: expect.any(String), name: '', position: 0 }],
      mergedNames: [],
    });
    expect(await parts.get(handle.id)).toEqual(handle);
  });

  it('a second role needs both roles named', async () => {
    const mouse = await parts.create('Laser mouse');
    expect(await codeOf(parts.addRole(mouse.id, 'ears'))).toBe('unnamed_role');
    const first = mouse.roles[0];
    if (first === undefined) throw new Error('no role');
    await parts.renameRole(mouse.id, first.id, 'body');
    expect(await codeOf(parts.addRole(mouse.id, ''))).toBe('unnamed_role');
    const named = await parts.addRole(mouse.id, 'ears');
    expect(named.roles.map((role) => [role.name, role.position])).toEqual([
      ['body', 0],
      ['ears', 1],
    ]);
    expect(await codeOf(parts.renameRole(mouse.id, first.id, ''))).toBe('unnamed_role');
  });

  it('reordering roles keeps their ids', async () => {
    const mouse = await parts.create('Striped mouse');
    const body = mouse.roles[0];
    if (body === undefined) throw new Error('no role');
    await parts.renameRole(mouse.id, body.id, 'body');
    await parts.addRole(mouse.id, 'ears');
    const withTail = await parts.addRole(mouse.id, 'tail');
    const ids = withTail.roles.map((role) => role.id);
    const reordered = await parts.reorderRoles(mouse.id, [ids[2], ids[0], ids[1]] as string[]);
    expect(reordered.roles).toEqual([
      { id: ids[2], name: 'tail', position: 0 },
      { id: ids[0], name: 'body', position: 1 },
      { id: ids[1], name: 'ears', position: 2 },
    ]);
    expect(await codeOf(parts.reorderRoles(mouse.id, [ids[0]] as string[]))).toBe('role_mismatch');
  });

  it('removes a role and keeps positions in a row, but never the last one', async () => {
    const mouse = await parts.create('Spotted mouse');
    const body = mouse.roles[0];
    if (body === undefined) throw new Error('no role');
    await parts.renameRole(mouse.id, body.id, 'body');
    const two = await parts.addRole(mouse.id, 'ears');
    const after = await parts.removeRole(mouse.id, body.id);
    expect(after.roles).toEqual([{ id: two.roles[1]?.id, name: 'ears', position: 0 }]);
    expect(await codeOf(parts.removeRole(mouse.id, two.roles[1]?.id as string))).toBe('last_role');
  });

  it('a part on a BOM line cannot be deleted, only archived', async () => {
    const clip = await parts.create('Feather clip A');
    await onBomLine(clip.id);
    expect(await codeOf(parts.delete(clip.id))).toBe('in_use');
    const archived = await parts.archive(clip.id, true);
    expect(archived.archived).toBe(true);
    expect((await parts.list({ archived: true })).map((part) => part.id)).toContain(clip.id);
    expect((await parts.list({ archived: false })).map((part) => part.id)).not.toContain(clip.id);
    expect((await parts.archive(clip.id, false)).archived).toBe(false);
  });

  it('a part nothing refers to is deleted', async () => {
    const post = await parts.create('Scratching post base');
    await parts.delete(post.id);
    expect(await parts.get(post.id)).toBeNull();
    expect(await codeOf(parts.delete(post.id))).toBe('not_found');
  });

  it('renames a part and refuses changes to one that does not exist', async () => {
    const ball = await parts.create('Ball');
    expect((await parts.rename(ball.id, 'Bell ball')).name).toBe('Bell ball');
    const missing = '00000000-0000-4000-8000-000000000000';
    expect(await codeOf(parts.rename(missing, 'Ghost'))).toBe('not_found');
    expect(await codeOf(parts.addRole(missing, 'ears'))).toBe('not_found');
    expect(await codeOf(parts.renameRole(ball.id, missing, 'ears'))).toBe('not_found');
  });
});
