import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { CatalogUnavailableError, FakeClock } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { folderTransport } from './folder.ts';
import { OrcaCatalogSource } from './source.ts';
import { FIXTURE, orcaFixture } from './testing.ts';

let folder: string;
const START = new Date('2026-10-27T10:00:00Z');

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'pb-orca-'));
  for (const [path, bytes] of orcaFixture()) {
    const target = join(folder, ...path.split('/'));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
});

afterAll(async () => {
  await rm(folder, { recursive: true, force: true });
});

describe('folderTransport', () => {
  it('reads a local profiles folder like the release on GitHub', async () => {
    const source = new OrcaCatalogSource(folderTransport(folder, { clock: new FakeClock(START) }));
    expect(await source.release()).toMatchObject({ label: 'local folder', commit: null });
    expect((await source.vendors()).map((vendor) => vendor.id)).toEqual([
      FIXTURE.OTHER,
      FIXTURE.VENDOR,
    ]);
    const { model, profiles } = await source.resolve(`${FIXTURE.VENDOR}/${FIXTURE.MITTENS}`, [
      '0.6',
    ]);
    expect(model.bed.maxHeight).toBe(250);
    expect(model.ref).toMatchObject({ url: null, commit: null, release: 'local folder' });
    expect(model.ref.blobSha).toMatch(/^[0-9a-f]{40}$/);
    expect(profiles).toHaveLength(1);
  });

  it('reads only files it listed', async () => {
    const transport = folderTransport(folder, { clock: new FakeClock(START) });
    const snapshot = await transport.snapshot();
    await expect(transport.read(snapshot, '../../etc/passwd')).rejects.toThrow(/no file/);
  });

  it('lists the folder once for a few seconds, then again to see files copied in', async () => {
    const clock = new FakeClock(START);
    const transport = folderTransport(folder, { clock });
    const first = await transport.snapshot();
    await writeFile(join(folder, 'litter-box.json'), '{}');
    try {
      expect(await transport.snapshot()).toBe(first);
      clock.advance(5_000);
      expect((await transport.snapshot()).files.has('litter-box.json')).toBe(true);
    } finally {
      await rm(join(folder, 'litter-box.json'));
    }
  });

  it('says so when the folder is missing, naming the folder only in the cause', async () => {
    const missing = join(folder, 'nowhere');
    const transport = folderTransport(missing, { clock: new FakeClock(START) });
    const error = await transport.snapshot().catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(CatalogUnavailableError);
    // The message reaches API answers; where the server keeps its files is for its log.
    expect((error as Error).message).toMatch(/Cannot read/);
    expect((error as Error).message).not.toContain(missing);
    expect(String((error as Error).cause)).toContain(missing);
  });
});
