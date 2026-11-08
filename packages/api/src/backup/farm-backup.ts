/**
 * Backing up a farm into one archive and restoring it into an empty farm (backup and restore design,
 * `docs/superpowers/specs/2026-11-08-backup-restore-design.md`).
 */
import { spawn } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, open, readdir, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { Readable, type Writable } from 'node:stream';
import type { Clock } from '@plastic-barrel/core';
import {
  clearFirstStart,
  createDatabase,
  inspectFarm,
  isKnownMigration,
  lastAppliedMigration,
  otherConnections,
} from '@plastic-barrel/db';
import { VERSION } from '../version.ts';
import { TarReader, TarWriter } from './tar.ts';

const FORMAT = 'plastic-barrel-backup';
const FORMAT_VERSION = 1;
const MANIFEST = 'manifest.json';
const DUMP = 'database.pgdump';
const FILES = 'files/';
const VOLUME_MARKER = '.plastic-barrel-volume';
const FINGERPRINT_LABEL = 'plastic-barrel backup key fingerprint';

/** Where a farm keeps its data: the server's `DATABASE_URL`, `PB_SECRET_KEY` and `PB_FILES_DIR`. */
export interface FarmLocation {
  databaseUrl: string;
  secretKey: Buffer;
  filesDir: string;
}

export interface Manifest {
  format: typeof FORMAT;
  formatVersion: typeof FORMAT_VERSION;
  appVersion: string;
  createdAt: string;
  lastMigration: string;
  secretKeyFingerprint: string;
}

/** A backup or restore that would be wrong to run; nothing has changed. */
export class BackupRefused extends Error {}

/** Tells whether two keys are the same and says nothing about the key. */
export function keyFingerprint(key: Buffer): string {
  return `hmac-sha256:${createHmac('sha256', key).update(FINGERPRINT_LABEL).digest('hex')}`;
}

/**
 * Writes the archive of the farm to `out`: the manifest, the database dump, then the files. The
 * server may keep running. `env` is the environment of `pg_dump`, `process.env` by default.
 */
export async function backupFarm(
  farm: FarmLocation,
  out: Writable,
  options: { clock: Clock; env?: NodeJS.ProcessEnv },
): Promise<void> {
  const db = createDatabase(farm.databaseUrl, 1);
  let lastMigration: string | null;
  try {
    lastMigration = await lastAppliedMigration(db);
  } finally {
    await db.destroy();
  }
  if (lastMigration === null) {
    throw new BackupRefused('The database has no migrations: nothing to back up');
  }
  const createdAt = options.clock.now();
  const manifest: Manifest = {
    format: FORMAT,
    formatVersion: FORMAT_VERSION,
    appVersion: VERSION,
    createdAt: createdAt.toISOString(),
    lastMigration,
    secretKeyFingerprint: keyFingerprint(farm.secretKey),
  };
  const work = await mkdtemp(join(tmpdir(), 'pb-backup-'));
  try {
    // The dump first, then the files: the files then cover every file the dump names.
    const dump = join(work, DUMP);
    await runTool('pg_dump', ['--format=custom', `--file=${dump}`], farm.databaseUrl, options.env);
    const tar = new TarWriter(out, createdAt);
    const text = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
    await tar.add(MANIFEST, text.length, Readable.from([text]));
    await addFile(tar, DUMP, dump);
    for (const path of await storedFiles(farm.filesDir)) {
      await addFile(tar, `${FILES}${path}`, join(farm.filesDir, path));
    }
    await tar.finish();
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/**
 * Loads an archive into an empty farm (design, section 4). The server must be stopped. Every
 * refusal comes before anything changes, and a restore that fails later leaves the farm empty.
 */
export async function restoreFarm(
  farm: FarmLocation,
  input: Readable,
  options: { env?: NodeJS.ProcessEnv } = {},
): Promise<void> {
  const tar = new TarReader(input);
  const manifest = await readManifest(tar);
  if (!isKnownMigration(manifest.lastMigration)) {
    throw new BackupRefused(
      `The archive was made at migration ${manifest.lastMigration}, which this build does not have: it comes from a newer build. Restore it with a build at least as new.`,
    );
  }
  if (manifest.secretKeyFingerprint !== keyFingerprint(farm.secretKey)) {
    throw new BackupRefused(
      "PB_SECRET_KEY does not match the key of the archive's farm, so its printer keys and other secrets would not decrypt. Use PB_SECRET_KEY of the machine the archive came from.",
    );
  }
  const db = createDatabase(farm.databaseUrl, 1);
  try {
    if ((await otherConnections(db)) > 0) {
      throw new BackupRefused(
        'Something else is connected to the database: stop the server before a restore.',
      );
    }
    const contents = await inspectFarm(db);
    if (contents.state === 'holds_data') {
      throw new BackupRefused(
        `The farm is not empty (${contents.reason}). A restore goes into an empty farm only.`,
      );
    }
    const present = (await storedFiles(farm.filesDir)).filter((path) => path !== VOLUME_MARKER);
    if (present.length > 0) {
      throw new BackupRefused(
        `PB_FILES_DIR (${farm.filesDir}) holds files: ${present.slice(0, 3).join(', ')}. A restore goes into an empty folder only.`,
      );
    }

    const work = await mkdtemp(join(tmpdir(), 'pb-restore-'));
    const staging = join(farm.filesDir, 'tmp', `restore-${randomUUID()}`);
    try {
      const dump = join(work, DUMP);
      if ((await tar.next())?.name !== DUMP) throw new BackupRefused('The archive has no database');
      await tar.pipeBody(createWriteStream(dump));
      await mkdir(staging, { recursive: true });
      for (let entry = await tar.next(); entry !== null; entry = await tar.next()) {
        const target = join(staging, filePath(entry.name));
        await mkdir(dirname(target), { recursive: true });
        await tar.pipeBody(createWriteStream(target));
      }
      // Everything is read: from here the archive is whole and the farm is replaced.
      if (contents.state === 'first_start') await clearFirstStart(db);
      await runTool(
        'pg_restore',
        ['--no-owner', '--no-privileges', '--single-transaction', '--exit-on-error', dump],
        farm.databaseUrl,
        options.env,
      );
      // The archive's marker belongs with the volume id in its dump; an old one would not match.
      await rm(join(farm.filesDir, VOLUME_MARKER), { force: true });
      for (const name of await readdir(staging)) {
        // Only empty folders are there, as the check above found no files.
        await rm(join(farm.filesDir, name), { recursive: true, force: true });
        await rename(join(staging, name), join(farm.filesDir, name));
      }
    } finally {
      await rm(staging, { recursive: true, force: true });
      await rm(work, { recursive: true, force: true });
    }
  } finally {
    await db.destroy();
  }
}

async function readManifest(tar: TarReader): Promise<Manifest> {
  const notBackup = new BackupRefused('This is not a plastic-barrel backup');
  let value: unknown;
  try {
    if ((await tar.next())?.name !== MANIFEST) throw notBackup;
    value = JSON.parse((await tar.readBody()).toString('utf8'));
  } catch {
    throw notBackup;
  }
  if (typeof value !== 'object' || value === null) throw notBackup;
  const manifest = value as Record<string, unknown>;
  if (manifest.format !== FORMAT) throw notBackup;
  if (manifest.formatVersion !== FORMAT_VERSION) {
    throw new BackupRefused(
      `The archive is in format ${String(manifest.formatVersion)}; this build knows format ${FORMAT_VERSION} only.`,
    );
  }
  if (
    typeof manifest.lastMigration !== 'string' ||
    typeof manifest.secretKeyFingerprint !== 'string'
  ) {
    throw new BackupRefused("The archive's manifest is damaged");
  }
  return manifest as unknown as Manifest;
}

/**
 * The path under `PB_FILES_DIR` of an archive entry. Anything that could leave the folder stops, and
 * so does `tmp/`: a backup never writes it, and the restore stages its files there.
 */
function filePath(name: string): string {
  const path = name.startsWith(FILES) ? name.slice(FILES.length) : '';
  const parts = path.split('/');
  if (
    path === '' ||
    parts[0] === 'tmp' ||
    parts.some((part) => part === '' || part === '.' || part === '..')
  ) {
    throw new BackupRefused(`The archive has an unsafe path ${name}`);
  }
  return path;
}

/** The files under `dir` that a backup carries, `tmp/` left out, in name order. */
async function storedFiles(dir: string): Promise<string[]> {
  let entries: Awaited<ReturnType<typeof listAll>>;
  try {
    entries = await listAll(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)))
    .filter((path) => !path.startsWith('tmp/'))
    .sort();
}

function listAll(dir: string) {
  return readdir(dir, { recursive: true, withFileTypes: true });
}

/** Adds a file to the archive; one deleted since the listing (a purged file) is left out. */
async function addFile(tar: TarWriter, name: string, path: string): Promise<void> {
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(path, 'r');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  try {
    const { size } = await handle.stat();
    await tar.add(name, size, handle.createReadStream({ autoClose: false }));
  } finally {
    await handle.close();
  }
}

/**
 * Runs `pg_dump` or `pg_restore` against the database. The password goes in `PGPASSWORD`, not on
 * the command line, where other users of the machine could read it.
 */
async function runTool(
  tool: string,
  args: string[],
  databaseUrl: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const url = new URL(databaseUrl);
  const password = decodeURIComponent(url.password);
  url.password = '';
  const child = spawn(tool, [`--dbname=${url.toString()}`, ...args], {
    env: password === '' ? env : { ...env, PGPASSWORD: password },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    stderr += chunk;
  });
  const code = await new Promise<number | null>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      throw new Error(
        `${tool} is not installed. Install the PostgreSQL 18 client (postgresql-client-18), or run the command in the Docker image.`,
      );
    }
    throw error;
  });
  if (code !== 0) throw new Error(`${tool} failed: ${stderr.trim()}`);
}
