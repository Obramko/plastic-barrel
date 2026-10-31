import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FileStorageError } from './files/index.ts';
import { detectImageType, IMAGE_KIND } from './images.ts';
import {
  createTestDatabase,
  createTestFiles,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';

let test: TestDatabase;
let storage: TestFiles;

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const JPEG = Buffer.from('ffd8ffe000104a464946', 'hex');
const WEBP = Buffer.concat([
  Buffer.from('RIFF'),
  Buffer.from([0x10, 0, 0, 0]),
  Buffer.from('WEBPVP8 '),
]);

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
});

afterAll(async () => {
  await test?.drop();
  await storage?.remove();
});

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

describe('IMAGE_KIND', () => {
  const store = (bytes: Buffer) => storage.files.put(Readable.from([bytes]), IMAGE_KIND);

  it('stores a picture once under its SHA-256, with the type read from its bytes', async () => {
    const first = await store(PNG);
    expect(first).toMatchObject({ backend: 'disk', mediaType: 'image/png', sizeBytes: PNG.length });
    expect(first.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect((await store(PNG)).sha256).toBe(first.sha256);
    expect((await store(WEBP)).mediaType).toBe('image/webp');
  });

  it('refuses an SVG, whatever it is called', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');
    await expect(store(svg)).rejects.toMatchObject({ code: 'file_type_not_allowed' });
    await expect(store(svg)).rejects.toBeInstanceOf(FileStorageError);
  });

  it('refuses a picture over 5 MiB', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]);
    await expect(store(big)).rejects.toMatchObject({ code: 'file_too_large' });
  });
});
