import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkCopyPath, checkNothingRuns, lossText } from './replace-farm.ts';

describe('lossText', () => {
  it('lists what the farm holds, how much is newer, and the people by name', () => {
    expect(
      lossText('2026-12-20T03:00:12.000Z', [
        { table: 'orders', total: 214, newer: 14, names: [] },
        { table: 'plate_versions', total: 40, newer: 0, names: [] },
        { table: 'users', total: 16, newer: 12, names: ['mittens', 'tigger'] },
      ]),
    ).toBe(`This farm holds data, and nothing has changed. Restoring the archive of 2026-12-20 03:00 UTC deletes:
  orders          214, of them 14 newer than the archive
  plate versions   40
  people           16, of them 12 newer than the archive (mittens, tigger and 10 more)
Changes made since to older orders, plates and settings are lost too.
To replace this farm, add: --replace --copy-to <path of a new archive>`);
  });
});

describe('checkNothingRuns', () => {
  it('names the printers and their plates, prints before starts', () => {
    const runs = [
      { printer: 'Luna', plate: 'Feather clips', state: 'paused' },
      { printer: 'Socks', plate: null, state: 'unclear' },
      { printer: 'Tigger', plate: null, state: 'preheating' },
    ];
    expect(() => checkNothingRuns(runs)).toThrow(/ {2}Luna: Feather clips\n {2}Socks\n/);
    expect(() => checkNothingRuns(runs)).not.toThrow(/Tigger/);
    expect(() => checkNothingRuns([])).not.toThrow();
  });
});

describe('checkCopyPath', () => {
  it('refuses a folder of the container itself and takes a mounted one, whatever it is on', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pb-copy-'));
    const files = join(dir, 'files');
    try {
      const path = join(dir, 'copy.tar');
      const { dev } = await stat(dir);
      await expect(checkCopyPath(path, files, dev)).rejects.toMatchObject({
        code: 'copy_needed',
        message: expect.stringContaining('inside the container'),
      });
      expect(await checkCopyPath(path, files, dev + 1)).toBe(path);
      expect(await checkCopyPath(path, files, null)).toBe(path);
    } finally {
      await rm(dir, { recursive: true });
    }
  });
});
