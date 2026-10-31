import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { FakeClock, rectangleBed } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FILE_GRACE_MS } from './files/index.ts';
import { IMAGE_KIND } from './images.ts';
import { LocationRepository } from './locations.ts';
import { PlaceRepository } from './places.ts';
import { PrinterModelRepository } from './printer-models.ts';
import { PrinterRepository } from './printers.ts';
import {
  createTestDatabase,
  createTestFiles,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';

let test: TestDatabase;

let storage: TestFiles;
let printers: PrinterRepository;
const clock = new FakeClock(new Date('2026-10-27T09:00:00Z'));

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db, { clock });
  printers = new PrinterRepository(test.db, randomBytes(32), storage.files);
});

afterAll(async () => {
  await test?.drop();
  await storage?.remove();
});

const now = new Date('2026-10-26T12:00:00Z');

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

  it('keeps the Spoolman spool active on a printer', async () => {
    const created = await printers.create({
      name: 'Ginger',
      adapter: 'moonraker',
      baseUrl: 'http://ginger.local',
      apiKey: null,
    });
    expect((await printers.get(created.id))?.spoolmanSpoolId).toBeNull();
    expect(await printers.setSpoolmanSpool(created.id, '10')).toBe(true);
    expect((await printers.get(created.id))?.spoolmanSpoolId).toBe('10');
    await printers.setSpoolmanSpool(created.id, null);
    expect((await printers.get(created.id))?.spoolmanSpoolId).toBeNull();
    expect(await printers.setSpoolmanSpool('00000000-0000-4000-8000-000000000000', '1')).toBe(
      false,
    );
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

  it('a printer without a place is in the default location', async () => {
    const farm = await new LocationRepository(test.db).default();
    const created = await printers.create({
      name: 'Luna',
      adapter: 'moonraker',
      baseUrl: 'http://luna.local',
      apiKey: null,
    });
    expect(created.location).toEqual({ id: farm.id, name: farm.name });
  });

  it("a printer in a place is in the place's location", async () => {
    const locations = new LocationRepository(test.db);
    const annex = await locations.create({ name: 'Annex', timeZone: null });
    const places = new PlaceRepository(test.db);
    const post = await places.create({
      name: 'Scratching post',
      kind: 'rack',
      rows: 1,
      columns: 1,
      locationId: annex.id,
    });
    const created = await printers.create({
      name: 'Tiger',
      adapter: 'moonraker',
      baseUrl: 'http://tiger.local',
      apiKey: null,
      placement: { placeId: post.id, row: 0, column: 0 },
    });
    expect(created.location).toEqual({ id: annex.id, name: 'Annex' });
    // Renaming the location shows in the printer; taking it out of the place puts it back.
    await locations.update(annex.id, { name: 'Garage' });
    expect((await printers.get(created.id))?.location).toEqual({ id: annex.id, name: 'Garage' });
    await printers.update(created.id, { placement: null });
    const farm = await locations.default();
    expect((await printers.get(created.id))?.location).toEqual({ id: farm.id, name: farm.name });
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
    expect(await printers.delete(created.id, now)).toBe(true);
    expect(await printers.get(created.id)).toBeNull();
    expect(await printers.delete(created.id, now)).toBe(false);
  });

  /** Stores a picture and returns its hash. */
  async function picture(...bytes: number[]): Promise<string> {
    const stored = await storage.files.put(Readable.from([Buffer.from(bytes)]), IMAGE_KIND);
    return stored.sha256;
  }

  async function newPrinter(name: string) {
    return printers.create({
      name,
      adapter: 'moonraker',
      baseUrl: `http://${name.toLowerCase()}.local`,
      apiKey: null,
    });
  }

  const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const JPEG_HEAD = [0xff, 0xd8, 0xff];

  it('shows its own photo, else its model’s picture', async () => {
    const models = new PrinterModelRepository(test.db, storage.files);
    const modelPicture = await picture(...PNG_HEAD, 1);
    const photo = await picture(...JPEG_HEAD, 2);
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

    await models.setModelImage(model.id, modelPicture, new Date('2026-10-27T10:00:00Z'));
    expect((await printers.get(created.id))?.photo).toEqual({ id: modelPicture, inherited: true });
    expect(await printers.setPhoto(created.id, photo)).toBe(true);
    expect((await printers.get(created.id))?.photo).toEqual({ id: photo, inherited: false });
    await printers.setPhoto(created.id, null);
    await printers.update(created.id, { profileId: null });
    expect(await printers.get(created.id)).toMatchObject({ profileId: null, photo: null });
  });

  it('holds its photo as a use and releases the old one when it changes', async () => {
    const first = await picture(...PNG_HEAD, 10);
    const second = await picture(...JPEG_HEAD, 11);
    const printer = await newPrinter('Tabby');
    expect(await printers.setPhoto(printer.id, first)).toBe(true);
    expect(await storage.files.isUsed(first, { consumers: ['printer'], role: 'photo' })).toBe(true);

    clock.advance(FILE_GRACE_MS + 1000);
    expect(await printers.setPhoto(printer.id, second)).toBe(true);
    expect(await storage.files.isUsed(second, { consumers: ['printer'] })).toBe(true);
    expect(await storage.files.stat(first)).toBeNull();
    expect(await storage.files.stat(second)).not.toBeNull();

    clock.advance(FILE_GRACE_MS + 1000);
    expect(await printers.setPhoto(printer.id, null)).toBe(true);
    expect(await storage.files.stat(second)).toBeNull();
  });

  it('keeps a photo another printer still shows', async () => {
    const shared = await picture(...PNG_HEAD, 20);
    const other = await picture(...JPEG_HEAD, 21);
    const one = await newPrinter('Biscuit');
    const two = await newPrinter('Toffee');
    await printers.setPhoto(one.id, shared);
    await printers.setPhoto(two.id, shared);
    clock.advance(FILE_GRACE_MS + 1000);

    await printers.setPhoto(one.id, other);
    expect(await storage.files.stat(shared)).not.toBeNull();
    expect((await printers.get(two.id))?.photo).toEqual({ id: shared, inherited: false });
    await printers.setPhoto(two.id, null);
    expect(await storage.files.stat(shared)).toBeNull();
  });

  it('releases its photo when it is deleted', async () => {
    const photo = await picture(...PNG_HEAD, 30);
    const printer = await newPrinter('Marmalade');
    await printers.setPhoto(printer.id, photo);
    clock.advance(FILE_GRACE_MS + 1000);
    expect(await printers.delete(printer.id, clock.now())).toBe(true);
    expect(await storage.files.stat(photo)).toBeNull();
  });

  it('does not attach a photo for a printer that does not exist', async () => {
    const photo = await picture(...PNG_HEAD, 40);
    expect(await printers.setPhoto('00000000-0000-4000-8000-000000000000', photo)).toBe(false);
    expect(await storage.files.isUsed(photo, { consumers: ['printer'] })).toBe(false);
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
