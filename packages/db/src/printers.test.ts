import { randomBytes } from 'node:crypto';
import { rectangleBed } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ImageRepository } from './images.ts';
import { PlaceRepository } from './places.ts';
import { PrinterModelRepository } from './printer-models.ts';
import { PrinterRepository } from './printers.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
let printers: PrinterRepository;

beforeAll(async () => {
  test = await createTestDatabase();
  printers = new PrinterRepository(test.db, randomBytes(32));
});

afterAll(async () => {
  await test?.drop();
});

describe('PrinterRepository', () => {
  it('stores a printer without exposing its key', async () => {
    const rack = await new PlaceRepository(test.db).create({
      name: 'Cat tower',
      kind: 'rack',
      rows: 3,
      columns: 3,
    });
    const created = await printers.create({
      name: 'Mittens',
      adapter: 'moonraker',
      baseUrl: 'http://mittens.local:7125',
      apiKey: 'mittens-key',
      tags: ['small'],
      placement: { placeId: rack.id, row: 2, column: 1 },
    });
    expect(created).toMatchObject({
      name: 'Mittens',
      adapter: 'moonraker',
      baseUrl: 'http://mittens.local:7125',
      tags: ['small'],
      place: { id: rack.id, name: 'Cat tower', row: 2, column: 1 },
      mode: 'auto',
      needsCheck: null,
      everConnected: false,
      plateCleared: true,
    });
    expect(JSON.stringify(created)).not.toContain('mittens-key');
    expect((await printers.list()).map((p) => p.name)).toContain('Mittens');
    expect(await printers.getSecret(created.id)).toBe('mittens-key');
    expect(await printers.hasSecret(created.id)).toBe(true);
  });

  it('keeps a printer without a key', async () => {
    const created = await printers.create({
      name: 'Socks',
      adapter: 'moonraker',
      baseUrl: 'http://socks.local',
      apiKey: null,
    });
    expect(await printers.getSecret(created.id)).toBeNull();
    expect(await printers.hasSecret(created.id)).toBe(false);
    expect((await printers.get(created.id))?.place).toBeNull();
  });

  it('persists the runtime state', async () => {
    const created = await printers.create({
      name: 'Tiger',
      adapter: 'moonraker',
      baseUrl: 'http://tiger.local',
      apiKey: null,
    });
    expect((await printers.get(created.id))?.finishedAt).toBeNull();
    await printers.updateRuntime(created.id, {
      mode: 'manual',
      needsCheck: { reason: 'print_cancelled' },
      everConnected: true,
      plateCleared: false,
      lastJobState: 'cancelled',
      lastKlippy: 'ready',
      finishedAt: new Date('2026-10-26T01:10:00Z'),
    });
    expect(await printers.get(created.id)).toMatchObject({
      lastJobState: 'cancelled',
      lastKlippy: 'ready',
      finishedAt: new Date('2026-10-26T01:10:00Z'),
      mode: 'manual',
      needsCheck: { reason: 'print_cancelled' },
      everConnected: true,
      plateCleared: false,
    });
  });

  it('rejects an unknown mode in the database', async () => {
    const created = await printers.create({
      name: 'Luna',
      adapter: 'moonraker',
      baseUrl: 'http://luna.local',
      apiKey: null,
    });
    await expect(
      test.db
        .updateTable('printers')
        .set({ mode: 'sleeping' })
        .where('id', '=', created.id)
        .execute(),
    ).rejects.toThrow();
  });

  it('updates and deletes a printer', async () => {
    const created = await printers.create({
      name: 'Ginger',
      adapter: 'moonraker',
      baseUrl: 'http://ginger.local',
      apiKey: 'old',
    });
    await printers.update(created.id, {
      name: 'Ginger 2',
      apiKey: 'new',
      tags: ['big'],
      placement: null,
    });
    expect(await printers.get(created.id)).toMatchObject({
      name: 'Ginger 2',
      tags: ['big'],
      place: null,
    });
    expect(await printers.getSecret(created.id)).toBe('new');
    await printers.update(created.id, { apiKey: null });
    expect(await printers.getSecret(created.id)).toBeNull();
    expect(await printers.delete(created.id)).toBe(true);
    expect(await printers.get(created.id)).toBeNull();
    expect(await printers.delete(created.id)).toBe(false);
  });

  it('shows its own photo, else its model’s picture', async () => {
    const images = new ImageRepository(test.db);
    const models = new PrinterModelRepository(test.db);
    const picture = await images.put(Buffer.from('89504e470d0a1a0a6d6f64656c', 'hex'));
    const photo = await images.put(Buffer.from('ffd8ff70686f746f', 'hex'));
    const model = await models.createModel({
      vendor: 'Whiskers Works',
      name: 'Mittens 220',
      bed: { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 },
    });
    const profile = await models.createProfile({ modelId: model.id, name: 'Mittens 0.4' });
    const created = await printers.create({
      name: 'Pumpkin',
      adapter: 'moonraker',
      baseUrl: 'http://pumpkin.local',
      apiKey: null,
      profileId: profile.id,
    });
    expect(created).toMatchObject({ profileId: profile.id, photo: null });

    await models.setModelImage(model.id, picture, new Date('2026-10-27T10:00:00Z'));
    expect((await printers.get(created.id))?.photo).toEqual({ id: picture, inherited: true });
    expect(await printers.setPhoto(created.id, photo)).toBe(true);
    expect((await printers.get(created.id))?.photo).toEqual({ id: photo, inherited: false });
    await printers.setPhoto(created.id, null);
    await printers.update(created.id, { profileId: null });
    expect(await printers.get(created.id)).toMatchObject({ profileId: null, photo: null });
  });

  it('refuses a profile that does not exist', async () => {
    await expect(
      printers.create({
        name: 'Ghost',
        adapter: 'moonraker',
        baseUrl: 'http://ghost.local',
        apiKey: null,
        profileId: '00000000-0000-4000-8000-000000000000',
      }),
    ).rejects.toMatchObject({ code: 'unknown_profile' });
  });
});
