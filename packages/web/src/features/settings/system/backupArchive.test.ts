import { describe, expect, it } from 'vitest';
import { readArchiveManifest } from './backupArchive.ts';

const MANIFEST = {
  format: 'plastic-barrel-backup',
  formatVersion: 1,
  appVersion: '0.0.0',
  createdAt: '2026-11-08T14:30:00.000Z',
  lastMigration: '0104-plate-version-projects',
  secretKeyFingerprint: 'hmac-sha256:3f0c',
};

/** A tar entry header as the server writes it: name, octal size and the ustar magic. */
function header(name: string, size: number): Uint8Array<ArrayBuffer> {
  const block = new Uint8Array(512);
  block.set(new TextEncoder().encode(name), 0);
  block.set(new TextEncoder().encode(`${size.toString(8).padStart(11, '0')}\0`), 124);
  block.set(new TextEncoder().encode('ustar\0'), 257);
  return block;
}

function archive(name: string, body: string): Blob {
  const bytes = new Uint8Array(new TextEncoder().encode(body));
  const padding = new Uint8Array((512 - (bytes.length % 512)) % 512);
  return new Blob([header(name, bytes.length), bytes, padding, header('database.pgdump', 4)]);
}

describe('readArchiveManifest', () => {
  it('reads the manifest from the first entry of the archive', async () => {
    expect(await readArchiveManifest(archive('manifest.json', JSON.stringify(MANIFEST)))).toEqual({
      ...MANIFEST,
      hasKey: false,
    });
  });

  it('says whether the archive carries its key', async () => {
    const withKey = { ...MANIFEST, secretKey: 'Qk9PTQ==' };
    expect(await readArchiveManifest(archive('manifest.json', JSON.stringify(withKey)))).toEqual({
      ...withKey,
      hasKey: true,
    });
  });

  it('answers null for anything else', async () => {
    expect(await readArchiveManifest(new Blob(['meow']))).toBeNull();
    expect(await readArchiveManifest(archive('whiskers.txt', '{}'))).toBeNull();
    expect(await readArchiveManifest(archive('manifest.json', 'not json'))).toBeNull();
    expect(
      await readArchiveManifest(archive('manifest.json', JSON.stringify({ format: 'cat-photos' }))),
    ).toBeNull();
  });
});
