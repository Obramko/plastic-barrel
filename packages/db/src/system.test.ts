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
  it('reports an unclean previous run', async () => {
    expect(await system.markRunning()).toBe(false);
    expect(await system.markRunning()).toBe(true);
    await system.markStopped();
    expect(await system.markRunning()).toBe(false);
  });

  it('remembers per printer that its print times were read back from its history', async () => {
    expect(await system.printTimesBackfilled('luna')).toBe(false);
    await system.markPrintTimesBackfilled('luna');
    await system.markPrintTimesBackfilled('luna');
    expect(await system.printTimesBackfilled('luna')).toBe(true);
    expect(await system.printTimesBackfilled('mittens')).toBe(false);
  });
});
