import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { pendingRestoreDir, runPendingRestore, stagePendingRestore } from './pending-restore.ts';

const FINISHED = new Date('2026-11-15T12:00:00Z');
const clock = { now: () => FINISHED };
const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function folder(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'pb-pending-'));
  dirs.push(dir);
  return dir;
}

/** A farm nothing can reach: a restore that gets as far as the database fails there. */
async function farm() {
  return {
    databaseUrl: 'postgres://nobody@127.0.0.1:1/none',
    secretKey: Buffer.alloc(32, 7),
    filesDir: await folder(),
  };
}

describe('pending restore', () => {
  it('is nothing when no archive waits', async () => {
    expect(await runPendingRestore(await farm(), { clock })).toBeNull();
  });

  it('keeps the archive and its key out of reach of others, next to the files', async () => {
    const location = await farm();
    const archive = join(await folder(), 'upload');
    await writeFile(archive, 'meow');
    await stagePendingRestore(location.filesDir, archive, {
      archiveKey: Buffer.alloc(32, 3),
      withoutSecrets: false,
    });
    const dir = pendingRestoreDir(location.filesDir);
    expect(existsSync(archive)).toBe(false);
    expect(await readFile(join(dir, 'archive.tar'), 'utf8')).toBe('meow');
    expect((await stat(join(dir, 'request.json'))).mode & 0o077).toBe(0);
    expect(JSON.parse(await readFile(join(dir, 'request.json'), 'utf8'))).toEqual({
      archiveKey: Buffer.alloc(32, 3).toString('base64'),
      withoutSecrets: false,
    });
  });

  it('answers a refused archive as failed and removes it', async () => {
    const location = await farm();
    const archive = join(await folder(), 'upload');
    await writeFile(archive, 'meow'.repeat(400));
    await stagePendingRestore(location.filesDir, archive, {
      archiveKey: null,
      withoutSecrets: false,
    });
    expect(await runPendingRestore(location, { clock })).toEqual({
      state: 'failed',
      finishedAt: FINISHED,
      archiveCreatedAt: null,
      code: 'not_a_backup',
      message: 'This is not a Plastic Barrel backup',
    });
    expect(existsSync(pendingRestoreDir(location.filesDir))).toBe(false);
    expect(await runPendingRestore(location, { clock })).toBeNull();
  });
});
