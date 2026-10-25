import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NotificationRepository } from './notifications.ts';
import { SystemStateRepository } from './system.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;

beforeAll(async () => {
  test = await createTestDatabase();
});

afterAll(async () => {
  await test?.drop();
});

describe('NotificationRepository', () => {
  it('lists newest first and filters unread', async () => {
    const notifications = new NotificationRepository(test.db);
    const first = await notifications.add({
      kind: 'print_finished',
      printerId: null,
      printerName: 'Mittens',
      createdAt: new Date('2026-10-26T01:00:00Z'),
    });
    await notifications.add({
      kind: 'needs_check',
      printerId: null,
      printerName: 'Socks',
      createdAt: new Date('2026-10-26T02:00:00Z'),
    });
    expect(
      (await notifications.list({ limit: 10, unreadOnly: false })).map((n) => n.printerName),
    ).toEqual(['Socks', 'Mittens']);
    await notifications.markRead([first.id], new Date('2026-10-26T03:00:00Z'));
    expect(
      (await notifications.list({ limit: 10, unreadOnly: true })).map((n) => n.printerName),
    ).toEqual(['Socks']);
  });
});

describe('SystemStateRepository', () => {
  it('detects a run that never stopped cleanly', async () => {
    const system = new SystemStateRepository(test.db);
    expect(await system.markRunning()).toBe(false);
    expect(await system.markRunning()).toBe(true);
    await system.markStopped();
    expect(await system.markRunning()).toBe(false);
  });
});
