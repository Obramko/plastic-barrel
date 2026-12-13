import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CameraFeedRepository } from './camera-feeds.ts';
import { PrinterRepository } from './printers.ts';
import {
  createTestDatabase,
  createTestFiles,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';

let test: TestDatabase;
let storage: TestFiles;
let feeds: CameraFeedRepository;
let printers: PrinterRepository;

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  feeds = new CameraFeedRepository(test.db);
  printers = new PrinterRepository(test.db, randomBytes(32), storage.files);
});

afterAll(async () => {
  await storage?.remove();
  await test?.drop();
});

const newPrinter = (name: string) =>
  printers.create({
    name,
    adapter: 'moonraker',
    baseUrl: `http://${name.toLowerCase()}.local:7125`,
    apiKey: null,
  });

const at = new Date('2026-12-13T10:00:00Z');

describe('camera feeds', () => {
  it('keeps a feed, finds it by key, and forgets the key once it is turned off', async () => {
    const mittens = await newPrinter('Mittens');
    const feed = await feeds.create({
      printerId: mittens.id,
      camera: 'Cam',
      key: 'mittens-key',
      createdBy: null,
      at,
    });
    expect(feed).toMatchObject({
      printerId: mittens.id,
      camera: 'Cam',
      key: 'mittens-key',
      state: 'pending_write',
      uid: null,
      failure: null,
      createdAt: at,
    });
    expect((await feeds.byKey('mittens-key'))?.id).toBe(feed.id);

    await feeds.update(feed.id, { state: 'written', uid: 'f1' });
    expect((await feeds.list()).find((one) => one.id === feed.id)).toMatchObject({
      state: 'written',
      uid: 'f1',
    });
    await feeds.update(feed.id, { state: 'pending_remove', key: null });
    expect(await feeds.byKey('mittens-key')).toBeNull();
    await feeds.delete(feed.id);
    expect((await feeds.list()).some((one) => one.id === feed.id)).toBe(false);
  });

  it("keeps one feed per printer and camera, and drops a printer's feeds", async () => {
    const whiskers = await newPrinter('Whiskers');
    const input = { printerId: whiskers.id, camera: 'Toolhead', createdBy: null, at };
    await feeds.create({ ...input, key: 'whiskers-1' });
    await expect(feeds.create({ ...input, key: 'whiskers-2' })).rejects.toThrow();
    await feeds.deleteForPrinter(whiskers.id);
    expect(await feeds.byKey('whiskers-1')).toBeNull();
  });
});
