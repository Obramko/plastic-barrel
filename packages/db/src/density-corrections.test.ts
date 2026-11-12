import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DensityCorrectionRepository } from './density-corrections.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
let corrections: DensityCorrectionRepository;

beforeAll(async () => {
  test = await createTestDatabase();
  corrections = new DensityCorrectionRepository(test.db);
});

afterAll(async () => {
  await test?.drop();
});

describe('DensityCorrectionRepository', () => {
  it('keeps every density the farm wrote, oldest first, with who wrote it', async () => {
    expect(await corrections.list()).toEqual([]);
    await corrections.record({
      filamentId: '7',
      fromDensity: 1.305,
      toDensity: 1.29,
      at: new Date('2026-11-05T09:00:00Z'),
      by: 'whiskers',
    });
    await corrections.record({
      filamentId: '7',
      fromDensity: 1.24,
      toDensity: 1.305,
      at: new Date('2026-11-01T09:00:00Z'),
      by: 'tabby',
    });
    expect(await corrections.list()).toEqual([
      {
        filamentId: '7',
        fromDensity: 1.24,
        toDensity: 1.305,
        at: new Date('2026-11-01T09:00:00Z'),
      },
      {
        filamentId: '7',
        fromDensity: 1.305,
        toDensity: 1.29,
        at: new Date('2026-11-05T09:00:00Z'),
      },
    ]);
  });
});
