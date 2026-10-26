import { randomBytes } from 'node:crypto';
import { rectangleBed } from '@plastic-barrel/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { detectImageType, ImageRepository } from './images.ts';
import { PrinterModelRepository } from './printer-models.ts';
import { PrinterRepository } from './printers.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
let images: ImageRepository;

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const JPEG = Buffer.from('ffd8ffe000104a464946', 'hex');
const WEBP = Buffer.concat([
  Buffer.from('RIFF'),
  Buffer.from([0x10, 0, 0, 0]),
  Buffer.from('WEBPVP8 '),
]);
const NOW = new Date('2026-10-27T10:00:00Z');

beforeAll(async () => {
  test = await createTestDatabase();
  images = new ImageRepository(test.db);
});

afterAll(async () => {
  await test?.drop();
});

/** Makes a picture look stored an hour ago, past the time pruning spares it. */
async function age(id: string): Promise<void> {
  await sql`update images set created_at = now() - interval '1 hour' where id = ${id}`.execute(
    test.db,
  );
}

describe('detectImageType', () => {
  it('reads the type from the signature', () => {
    expect(detectImageType(PNG)).toBe('image/png');
    expect(detectImageType(JPEG)).toBe('image/jpeg');
    expect(detectImageType(WEBP)).toBe('image/webp');
  });

  it('refuses anything else, such as an SVG', () => {
    expect(detectImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(detectImageType(Buffer.from('RIFF0000WAVE'))).toBeNull();
    expect(detectImageType(new Uint8Array())).toBeNull();
  });
});

describe('ImageRepository', () => {
  it('stores a picture once under its SHA-256', async () => {
    const id = await images.put(PNG);
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    expect(await images.put(PNG)).toBe(id);
    expect(await images.get(id)).toEqual({ id, mediaType: 'image/png', bytes: PNG });
    expect(await images.get('0'.repeat(64))).toBeNull();
  });

  it('refuses bytes that are no picture', async () => {
    await expect(images.put(Buffer.from('cat'))).rejects.toThrow(TypeError);
  });

  it('prunes only the pictures nobody shows', async () => {
    const models = new PrinterModelRepository(test.db);
    const printers = new PrinterRepository(test.db, randomBytes(32));
    const modelPicture = await images.put(JPEG);
    const photo = await images.put(WEBP);
    const orphan = await images.put(Buffer.concat([PNG, Buffer.from('orphan')]));
    const model = await models.createModel({
      vendor: 'Whiskers Works',
      name: 'Mittens 220',
      bed: { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 },
    });
    await models.setModelImage(model.id, modelPicture, NOW);
    const printer = await printers.create({
      name: 'Mittens',
      adapter: 'moonraker',
      baseUrl: 'http://mittens.local',
      apiKey: null,
    });
    await printers.setPhoto(printer.id, photo);
    for (const id of [modelPicture, photo, orphan]) await age(id);

    await images.prune();
    expect(await images.get(orphan)).toBeNull();
    expect(await images.get(modelPicture)).not.toBeNull();
    expect(await images.get(photo)).not.toBeNull();
  });

  it('keeps a picture stored in the last few minutes, so one being set is not pruned', async () => {
    const fresh = await images.put(Buffer.concat([PNG, Buffer.from('fresh')]));
    await images.prune();
    expect(await images.get(fresh)).not.toBeNull();
  });

  it('counts a picture stored again as fresh', async () => {
    const again = await images.put(Buffer.concat([PNG, Buffer.from('again')]));
    await age(again);
    expect(await images.put(Buffer.concat([PNG, Buffer.from('again')]))).toBe(again);
    await images.prune();
    expect(await images.get(again)).not.toBeNull();
  });
});
