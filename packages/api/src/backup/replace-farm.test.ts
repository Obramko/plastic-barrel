import { existsSync } from 'node:fs';
import { cp, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import {
  commitRestore,
  DiskBackend,
  restoreNote,
  setAside,
  setAsideFarm,
  takeServerLock,
} from '@plastic-barrel/db';
import { insertOldUser, seedRun, type TestDatabase } from '@plastic-barrel/db/testing';
import { sql } from 'kysely';
import { beforeAll, describe, expect, it } from 'vitest';
import type { FarmLocation, RestoreStep } from './farm-backup.ts';
import {
  backup,
  cleanUp,
  clock,
  database,
  emptyFarm,
  fileDigests,
  folder,
  KEY,
  printerKey,
  query,
  restore,
  seededFarm,
  tableDigests,
  toolsEnv,
  useFarms,
} from './farm-test-support.ts';
import { runPendingRestore, stagePendingRestore } from './pending-restore.ts';
import { recoverRestore } from './recover-restore.ts';
import { TarReader } from './tar.ts';

const SLOW = { timeout: 60_000 };

useFarms();

type Farm = { test: TestDatabase; farm: FarmLocation };
type Digests = { rows: Record<string, string>; files: Record<string, string> };

async function digests({ test, farm }: Farm): Promise<Digests> {
  return { rows: await tableDigests(test), files: await fileDigests(farm.filesDir) };
}

/** The archive every test restores, and what a farm restored from it holds. */
let archive: Buffer;
let archived: Digests;

beforeAll(async () => {
  const source = await seededFarm();
  archive = await backup(source.farm);
  archived = await digests(source);
  await cleanUp();
}, 60_000);

/** A farm that went on after the archive: a part, a person and a file the archive does not have. */
async function currentFarm(): Promise<Farm> {
  const current = await seededFarm();
  await query(current.test.url, async (db) => {
    await insertOldUser(db, 'tigger', []);
    await db.insertInto('parts').values({ name: 'Laser lens' }).execute();
  });
  await mkdir(join(current.farm.filesDir, 'blobs', 'aa', 'bb'), { recursive: true });
  await writeFile(join(current.farm.filesDir, 'blobs', 'aa', 'bb', 'aabb'), 'meow');
  return current;
}

async function addRun(farm: Farm, state: string): Promise<void> {
  await query(farm.test.url, async (db) => {
    await seedRun(db, '00000000-0000-4000-8000-000000000001');
    await db.updateTable('print_runs').set({ state }).execute();
  });
}

async function copyPath(): Promise<string> {
  return join(await folder(), 'copy.tar');
}

function replacing(copyTo: string | null, whilePrinting = false) {
  return { replace: { copyTo, whilePrinting, clock } };
}

/** What is left in `tmp/`, where a restore stages its files. */
async function leftovers(farm: FarmLocation): Promise<string[]> {
  const tmp = join(farm.filesDir, 'tmp');
  return existsSync(tmp) ? readdir(tmp) : [];
}

const note = (farm: Farm) => query(farm.test.url, (db) => restoreNote(db));

describe('replacing a farm that holds data', SLOW, () => {
  it('gives the farm of the archive: every row and every file, and nothing of the old one', async () => {
    const current = await currentFarm();
    const result = await restore(current.farm, archive, replacing(await copyPath()));
    expect(result.replaced).toBe(true);
    expect(await digests(current)).toEqual(archived);
    expect(await leftovers(current.farm)).toEqual([]);
    expect(await note(current)).toEqual({ replaced: true, files: null });
    await query(current.test.url, (db) =>
      new DiskBackend({ dir: current.farm.filesDir }).claim(db),
    );
  });

  it('takes an archive whose key is lost, and still keeps the copy of the old farm', async () => {
    const current = await currentFarm();
    const farm = { ...current.farm, secretKey: Buffer.alloc(32, 9) };
    const copy = await copyPath();
    const result = await restore(farm, archive, { ...replacing(copy), withoutSecrets: true });
    expect(result).toMatchObject({ replaced: true, missing: [{ kind: 'printer', name: 'Luna' }] });
    expect(existsSync(copy)).toBe(true);
    expect(await printerKey(current.test, farm.secretKey)).toBeNull();
  });

  it('first writes a copy that brings the replaced farm back', async () => {
    const current = await currentFarm();
    const before = await digests(current);
    const copy = await copyPath();
    await restore(current.farm, archive, replacing(copy));

    const elsewhere = await emptyFarm();
    await restore(elsewhere.farm, await readFile(copy));
    expect(await digests(elsewhere)).toEqual(before);
    // The copy belongs to this server, whose `.env` has the key.
    const reader = new TarReader(Readable.from([await readFile(copy)]));
    await reader.next();
    expect(JSON.parse((await reader.readBody()).toString())).not.toHaveProperty('secretKey');
  });

  it('leaves files in the folder that are neither the farm’s nor the archive’s', async () => {
    const current = await currentFarm();
    await writeFile(join(current.farm.filesDir, 'notes.txt'), 'feed the cat');
    await restore(current.farm, archive, replacing(await copyPath()));
    expect(await readFile(join(current.farm.filesDir, 'notes.txt'), 'utf8')).toBe('feed the cat');
  });

  it('replaces a farm at another migration than the archive', async () => {
    const current = await currentFarm();
    await query(current.test.url, (db) =>
      sql`insert into kysely_migration (name, timestamp) values ('9999-laser-mouse', '2027')`.execute(
        db,
      ),
    );
    await restore(current.farm, archive, replacing(await copyPath()));
    expect(await digests(current)).toEqual(archived);
  });

  it('goes on while something prints when told to', async () => {
    const current = await currentFarm();
    await addRun(current, 'preheating');
    await restore(current.farm, archive, replacing(await copyPath(), true));
    expect(await digests(current)).toEqual(archived);
  });

  it('makes no copy of an empty farm', async () => {
    const target = await emptyFarm();
    const result = await restore(target.farm, archive, replacing(null));
    expect(result.replaced).toBe(false);
    expect(await digests(target)).toEqual(archived);
    expect(await note(target)).toEqual({ replaced: false, files: null });
  });
});

describe('replacing is refused, with nothing changed,', SLOW, () => {
  async function refusal(current: Farm, options: Parameters<typeof restore>[2]): Promise<Error> {
    const before = await digests(current);
    const error = await restore(current.farm, archive, options).then(
      () => null,
      (e: Error) => e,
    );
    expect(await digests(current)).toEqual(before);
    expect(await leftovers(current.farm)).toEqual([]);
    expect(await note(current)).toBeNull();
    return error as Error;
  }

  it('without the flag, and says what would be lost', async () => {
    const error = await refusal(await currentFarm(), {});
    expect(error).toMatchObject({ code: 'farm_not_empty' });
    expect(error.message).toContain('Restoring the archive of 2026-11-08 14:30 UTC deletes:');
    expect(error.message).toMatch(/ {2}people +3, of them 3 newer than the archive \(.*tigger.*\)/);
    expect(error.message).toContain('--replace --copy-to');
  });

  it('without a place for the copy', async () => {
    expect(await refusal(await currentFarm(), replacing(null))).toMatchObject({
      code: 'copy_needed',
    });
  });

  it('when the copy would overwrite a file', async () => {
    const copy = await copyPath();
    await writeFile(copy, 'an older copy');
    const error = await refusal(await currentFarm(), replacing(copy));
    expect(error).toMatchObject({ code: 'copy_needed' });
    expect(await readFile(copy, 'utf8')).toBe('an older copy');
  });

  it('when the folder for the copy is not there', async () => {
    const error = await refusal(await currentFarm(), replacing('/nonexistent/copy.tar'));
    expect(error).toMatchObject({ code: 'copy_needed' });
  });

  it('when the copy would go into the folder that is replaced', async () => {
    const current = await currentFarm();
    const error = await refusal(current, replacing(join(current.farm.filesDir, 'copy.tar')));
    expect(error).toMatchObject({ code: 'copy_needed' });
    expect(error.message).toContain('PB_FILES_DIR');
  });

  it('while something prints, and names the printer', async () => {
    const current = await currentFarm();
    await addRun(current, 'printing');
    const copy = await copyPath();
    const error = await refusal(current, replacing(copy));
    expect(error).toMatchObject({ code: 'farm_printing' });
    expect(error.message).toContain('Luna');
    expect(error.message).toContain('--while-printing');
    expect(existsSync(copy)).toBe(false);
  });

  it('while a start is under way', async () => {
    const current = await currentFarm();
    await addRun(current, 'preheating');
    const error = await refusal(current, replacing(await copyPath()));
    expect(error).toMatchObject({ code: 'farm_starting' });
    expect(error.message).toContain('Luna');
  });

  it('while a server holds the lock', async () => {
    const current = await currentFarm();
    const lock = await takeServerLock(current.test.url);
    try {
      const error = await restore(current.farm, archive, replacing(await copyPath())).then(
        () => null,
        (e: Error) => e,
      );
      expect(error).toMatchObject({ code: 'farm_in_use' });
    } finally {
      await lock.release();
    }
  });

  it('when the database is not a farm', async () => {
    const test = await database({ empty: true });
    await query(test.url, (db) => sql`create table cats (name text)`.execute(db));
    const farm = { databaseUrl: test.url, secretKey: KEY, filesDir: await folder() };
    await expect(restore(farm, archive, replacing(await copyPath()))).rejects.toMatchObject({
      code: 'farm_not_empty',
    });
  });

  it('when the archive ends early', async () => {
    const current = await currentFarm();
    const before = await digests(current);
    const cut = archive.subarray(0, archive.length - 2048);
    const copy = await copyPath();
    await expect(restore(current.farm, cut, replacing(copy))).rejects.toThrow(/ends early/);
    expect(await digests(current)).toEqual(before);
    expect(existsSync(copy)).toBe(false);
  });

  it('when the copy cannot be read back', async () => {
    const current = await currentFarm();
    const before = await digests(current);
    const copy = await copyPath();
    const failing = restore(current.farm, archive, {
      ...replacing(copy),
      onStep: async (step) => {
        if (step === 'copied') await writeFile(copy, 'meow'.repeat(400));
      },
    });
    await expect(failing).rejects.toThrow(/copy.*nothing has changed/i);
    expect(await digests(current)).toEqual(before);
  });
});

describe('a restore that fails', SLOW, () => {
  /** Restores and fails right after `failing`. */
  function interrupted(current: Farm, copy: string, failing: RestoreStep): Promise<unknown> {
    return restore(current.farm, archive, {
      ...replacing(copy),
      onStep: (step) => {
        if (step === failing) throw new Error('the cat pulled the plug');
      },
    });
  }

  it.each(['unpacked', 'copied', 'verified', 'set_aside', 'loaded', 'secrets_ready'] as const)(
    'after %s leaves the farm as it was',
    async (step) => {
      const current = await currentFarm();
      const before = await digests(current);
      await expect(interrupted(current, await copyPath(), step)).rejects.toThrow(/pulled the plug/);
      expect(await digests(current)).toEqual(before);
      expect(await query(current.test.url, setAsideFarm)).toBe(false);
      expect(await note(current)).toBeNull();
      expect(await leftovers(current.farm)).toEqual([]);
    },
  );

  it('after the commit is finished by the next start', async () => {
    const current = await currentFarm();
    await expect(interrupted(current, await copyPath(), 'committed')).rejects.toThrow(
      /restored.*start the server/i,
    );
    expect(await recoverRestore(current.farm)).toBe('finished');
    expect(await digests(current)).toEqual(archived);
    expect(await leftovers(current.farm)).toEqual([]);
    expect(await recoverRestore(current.farm)).toBeNull();
  });

  it('in an empty farm leaves it empty, as after its first start', async () => {
    const test = await database();
    const farm = { databaseUrl: test.url, secretKey: KEY, filesDir: await folder() };
    const target = { test, farm };
    const before = await digests(target);
    await expect(interrupted(target, await copyPath(), 'loaded')).rejects.toThrow();
    expect(await digests(target)).toEqual(before);
  });

  it('because pg_restore fails leaves the farm as it was', async () => {
    const current = await currentFarm();
    const before = await digests(current);
    // The image of the tools is there, but the dump is not one.
    const broken = Buffer.from(archive);
    const dump = broken.indexOf('PGDMP');
    broken.fill(0, dump + 200, dump + 4000);
    await expect(restore(current.farm, broken, replacing(await copyPath()))).rejects.toThrow(
      /the farm is as it was: pg_restore failed/,
    );
    expect(await digests(current)).toEqual(before);
  });
});

describe('recoverRestore, after the process was killed', SLOW, () => {
  it('puts back a farm that was set aside', async () => {
    const current = await currentFarm();
    const before = await digests(current);
    await query(current.test.url, async (db) => {
      await setAside(db);
      await sql`create table half_loaded (name text)`.execute(db);
    });
    expect(await recoverRestore(current.farm)).toBe('undone');
    expect(await digests(current)).toEqual(before);
  });

  it('is run by the next restore before its own checks', async () => {
    const current = await currentFarm();
    await query(current.test.url, setAside);
    await expect(restore(current.farm, archive)).rejects.toMatchObject({ code: 'farm_not_empty' });
    expect(await query(current.test.url, setAsideFarm)).toBe(false);
  });

  it.each([
    'before the old files moved',
    'after the old files moved',
    'after some of the new ones are in place',
  ])('finishes the files, stopped %s', async (moment) => {
    const current = await currentFarm();
    const dir = current.farm.filesDir;
    // The farm of the archive is committed; its files wait in tmp/restore-cat.
    const target = await emptyFarm();
    await restore(target.farm, archive);
    await query(current.test.url, async (db) => {
      await setAside(db);
      await sql`create table system_state (key text primary key, value jsonb not null)`.execute(db);
      await commitRestore(db, { replaced: true, files: 'restore-cat' });
    });
    const work = join(dir, 'tmp', 'restore-cat');
    await mkdir(join(work, 'old'), { recursive: true });
    const staged = join(work, moment === 'before the old files moved' ? 'new' : 'placing');
    await mkdir(staged);
    const names = (await readdir(target.farm.filesDir)).filter((name) => name !== 'tmp');
    for (const name of names) {
      await cp(join(target.farm.filesDir, name), join(staged, name), { recursive: true });
    }
    if (moment !== 'before the old files moved') {
      for (const name of names) await rename(join(dir, name), join(work, 'old', name));
    }
    if (moment === 'after some of the new ones are in place') {
      await rename(join(staged, 'blobs'), join(dir, 'blobs'));
    }
    expect(await recoverRestore(current.farm)).toBe('finished');
    expect(await fileDigests(dir)).toEqual(archived.files);
    expect(await leftovers(current.farm)).toEqual([]);
  });

  it('ends a pending restore that was stopped after its commit as restored', async () => {
    const target = await emptyFarm();
    const upload = join(await folder(), 'upload');
    await writeFile(upload, archive);
    await stagePendingRestore(target.farm.filesDir, upload, {
      archiveKey: null,
      withoutSecrets: false,
    });
    // The first start loads the archive and dies before the files are in place.
    const onStep = (step: RestoreStep) => {
      if (step === 'committed') throw new Error('the cat pulled the plug');
    };
    await expect(restore(target.farm, archive, { onStep })).rejects.toThrow();

    const outcome = await runPendingRestore(target.farm, { clock, env: toolsEnv() });
    expect(outcome).toMatchObject({ state: 'restored', code: null });
    expect(await digests(target)).toEqual(archived);
  });

  it('changes nothing on a farm that was not being restored', async () => {
    const current = await currentFarm();
    const before = await digests(current);
    expect(await recoverRestore(current.farm)).toBeNull();
    const empty = await emptyFarm();
    expect(await recoverRestore(empty.farm)).toBeNull();
    expect(await digests(current)).toEqual(before);
  });
});

describe('a backup while a restore is unfinished', SLOW, () => {
  it('is refused, since it would hold neither farm', async () => {
    const current = await currentFarm();
    await query(current.test.url, setAside);
    await expect(backup(current.farm)).rejects.toThrow(/restore.*did not finish/i);
  });
});
