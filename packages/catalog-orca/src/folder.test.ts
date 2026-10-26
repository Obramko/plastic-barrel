import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { folderTransport } from './folder.ts';
import { OrcaCatalogSource } from './source.ts';
import { FIXTURE, orcaFixture } from './testing.ts';

let folder: string;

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
    const source = new OrcaCatalogSource(folderTransport(folder));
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
    const transport = folderTransport(folder);
    const snapshot = await transport.snapshot();
    await expect(transport.read(snapshot, '../../etc/passwd')).rejects.toThrow(/no file/);
  });

  it('says so when the folder is missing', async () => {
    const transport = folderTransport(join(folder, 'nowhere'));
    await expect(transport.snapshot()).rejects.toThrow(/Cannot read/);
  });
});
