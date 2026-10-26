import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SystemStateRepository } from './system.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
let system: SystemStateRepository;

beforeAll(async () => {
  test = await createTestDatabase();
  system = new SystemStateRepository(test.db);
});

afterAll(async () => {
  await test?.drop();
});

describe('SystemStateRepository', () => {
  it('knows no visit on a fresh database, then keeps the latest one', async () => {
    expect(await system.lastVisitAt()).toBeNull();
    await system.saveLastVisitAt(new Date('2026-10-26T14:00:00Z'));
    await system.saveLastVisitAt(new Date('2026-10-26T15:00:00Z'));
    expect(await system.lastVisitAt()).toEqual(new Date('2026-10-26T15:00:00Z'));
  });

  it('reports an unclean previous run', async () => {
    expect(await system.markRunning()).toBe(false);
    expect(await system.markRunning()).toBe(true);
    await system.markStopped();
    expect(await system.markRunning()).toBe(false);
  });
});
