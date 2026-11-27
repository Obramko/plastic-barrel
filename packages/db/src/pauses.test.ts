import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PauseRepository } from './pauses.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
let pauses: PauseRepository;

beforeAll(async () => {
  test = await createTestDatabase();
  pauses = new PauseRepository(test.db);
});

afterAll(async () => {
  await test?.drop();
});

beforeEach(async () => {
  await sql`delete from pauses`.execute(test.db);
});

const at = (time: string) => new Date(`2026-11-27T${time}:00Z`);
const NIGHT = '00000000-0000-4000-8000-00000000a001';
const EYES = '00000000-0000-4000-8000-00000000a002';

describe('PauseRepository (rethink spec 11.7)', () => {
  it('keeps a pause until it is resumed, and one with an end until that end', async () => {
    await pauses.pause({
      kind: 'queue',
      targetId: NIGHT,
      until: null,
      byId: null,
      by: 'tabby',
      at: at('09:00'),
    });
    await pauses.pause({
      kind: 'part',
      targetId: EYES,
      until: at('10:00'),
      byId: null,
      by: 'tabby',
      at: at('09:00'),
    });
    expect((await pauses.inForce(at('09:30'))).map((one) => one.kind)).toEqual(['queue', 'part']);
    expect((await pauses.inForce(at('10:00'))).map((one) => one.kind)).toEqual(['queue']);
    expect(await pauses.resume('queue', NIGHT)).toBe(true);
    expect(await pauses.resume('queue', NIGHT)).toBe(false);
    expect(await pauses.prune(at('10:00'))).toBe(1);
  });

  it('pausing again changes the end of the same pause', async () => {
    await pauses.pause({
      kind: 'part',
      targetId: EYES,
      until: at('10:00'),
      byId: null,
      by: 'tabby',
      at: at('09:00'),
    });
    await pauses.pause({
      kind: 'part',
      targetId: EYES,
      until: null,
      byId: null,
      by: 'mittens',
      at: at('09:10'),
    });
    expect(await pauses.inForce(at('11:00'))).toEqual([
      { kind: 'part', targetId: EYES, until: null, byId: null, by: 'mittens', at: at('09:10') },
    ]);
  });
});
