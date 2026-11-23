import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PartRepository } from '../parts.ts';
import { PlateRepository } from '../plates.ts';
import {
  createTestDatabase,
  createTestFiles,
  type TestDatabase,
  type TestFiles,
} from '../test-db.ts';
import { seedDevelopment } from './catalog.ts';

let test: TestDatabase;
let storage: TestFiles;

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
});

afterAll(async () => {
  await storage?.remove();
  await test?.drop();
});

describe('the development seed', () => {
  it('the seed fills an empty database and refuses one with plates', async () => {
    const seeded = await seedDevelopment(test.db, storage.files);
    const plates = new PlateRepository(test.db);
    const all = await plates.list();
    expect(all.map((plate) => plate.name)).toEqual([
      'Feather clips',
      'Laser mice',
      'Wand handles x4',
    ]);
    const clips = await plates.get(seeded.plates.clips);
    expect(clips?.versions.map((v) => v.hasFile)).toEqual([true, false]);
    const mice = await plates.get(seeded.plates.mice);
    expect(mice?.versions[0]?.unmapped).toEqual([
      { partId: seeded.parts.mouse, roleId: seeded.roles.ears },
    ]);
    expect(mice?.versions[1]?.unmapped).toEqual([]);
    const mouse = await new PartRepository(test.db, storage.files).get(seeded.parts.mouse);
    expect(mouse?.roles.map((role) => role.name)).toEqual(['body', 'ears']);
    const { rows } = await sql<{ name: string; state: string }>`
      select name, state from orders order by name`.execute(test.db);
    expect(rows).toEqual([
      { name: 'Cat wands', state: 'active' },
      { name: 'Laser mice', state: 'active' },
    ]);
    await expect(seedDevelopment(test.db, storage.files)).rejects.toThrow(/already has plates/);
  });
});
