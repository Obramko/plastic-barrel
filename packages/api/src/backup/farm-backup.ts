/**
 * Backing up a farm into one archive and restoring it, into an empty farm or over one that holds data
 * (`docs/superpowers/specs/2026-11-08-backup-restore-design.md`, "design" below, and
 * `2026-12-23-restore-over-farm-design.md`, "restore over a farm design").
 */
import { spawn } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, mkdtemp, open, readdir, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { Readable, type Writable } from 'node:stream';
import { finished } from 'node:stream/promises';
import type { Clock } from '@plastic-barrel/core';
import type { Database, MissingSecret } from '@plastic-barrel/db';
import {
  clearSecrets,
  commitRestore,
  createDatabase,
  farmLoss,
  inspectFarm,
  isKnownMigration,
  lastAppliedMigration,
  MissingSecretRepository,
  openRuns,
  otherConnections,
  reencryptSecrets,
  restoreNote,
  ServerLockHeldError,
  setAside,
  setAsideFarm,
  takeServerLock,
} from '@plastic-barrel/db';
import type { Kysely } from 'kysely';
import { VERSION } from '../version.ts';
import { type Recovery, recover } from './recover-restore.ts';
import { checkCopyPath, checkNothingRuns, lossText, type ReplaceRequest } from './replace-farm.ts';
import { stagedDir, VOLUME_MARKER, workDir } from './restore-files.ts';
import { TarReader, TarWriter } from './tar.ts';

const FORMAT = 'plastic-barrel-backup';
const FORMAT_VERSION = 1;
const MANIFEST = 'manifest.json';
const DUMP = 'database.pgdump';
const FILES = 'files/';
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
  /** `PB_SECRET_KEY` itself, base64, when the person chose to put it in the archive (design, 6.3). */
  secretKey?: string;
}

/** Why a restore is refused, as the API names it (docs/api/errors.md). */
export type RefusalCode =
  | 'not_a_backup'
  | 'backup_format_unknown'
  | 'backup_from_newer_build'
  | 'backup_damaged'
  | 'backup_changed'
  | 'secret_key_needed'
  | 'secret_key_mismatch'
  | 'farm_not_empty'
  | 'farm_in_use';

/** A restore that would be wrong to run; nothing has changed. */
export class BackupRefused extends Error {
  readonly code: RefusalCode;

  constructor(code: RefusalCode, message: string) {
    super(message);
    this.code = code;
  }
}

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
  options: { clock: Clock; env?: NodeJS.ProcessEnv; withKey?: boolean },
): Promise<void> {
  const db = createDatabase(farm.databaseUrl, 1);
  let lastMigration: string | null;
  try {
    if (await setAsideFarm(db)) throw unfinishedRestore();
    lastMigration = await lastAppliedMigration(db);
    if (lastMigration !== null && (await restoreNote(db))?.files != null) throw unfinishedRestore();
  } finally {
    await db.destroy();
  }
  if (lastMigration === null) {
    throw new Error('The database has no migrations: nothing to back up');
  }
  const createdAt = options.clock.now();
  const manifest: Manifest = {
    format: FORMAT,
    formatVersion: FORMAT_VERSION,
    appVersion: VERSION,
    createdAt: createdAt.toISOString(),
    lastMigration,
    secretKeyFingerprint: keyFingerprint(farm.secretKey),
    ...(options.withKey === true ? { secretKey: farm.secretKey.toString('base64') } : {}),
  };
  const work = await mkdtemp(join(tmpdir(), 'pb-backup-'));
  try {
    // The manifest leaves before the dump runs, so a download shows its first bytes at once.
    const tar = new TarWriter(out, createdAt);
    const text = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
    await tar.add(MANIFEST, text.length, Readable.from([text]));
    // The dump first, then the files: the files then cover every file the dump names.
    const dump = join(work, DUMP);
    await runTool('pg_dump', ['--format=custom', `--file=${dump}`], farm.databaseUrl, options.env);
    await addFile(tar, DUMP, dump);
    for (const path of await storedFiles(farm.filesDir)) {
      await addFile(tar, `${FILES}${path}`, join(farm.filesDir, path));
    }
    await tar.finish();
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/** A backup now would hold a mix of two farms, or a farm without its files. */
function unfinishedRestore(): Error {
  return new Error(
    'A restore of this farm did not finish, or is still running. Start the server: it finishes or undoes it. Then back up the farm.',
  );
}

/**
 * Writes the archive of the farm into a new file, under another name until it is complete, so a
 * broken run leaves nothing that looks like a backup.
 */
export async function backupToFile(
  farm: FarmLocation,
  path: string,
  options: Parameters<typeof backupFarm>[2],
): Promise<void> {
  if (existsSync(path)) throw new Error(`${path} exists already`);
  const partial = `${path}.partial`;
  const out = createWriteStream(partial, { flush: true });
  try {
    await backupFarm(farm, out, options);
    out.end();
    await finished(out);
    await rename(partial, path);
  } catch (error) {
    out.destroy();
    await rm(partial, { force: true });
    throw error;
  }
}

/** Reads an archive back whole, and lets `pg_restore` read the contents of its dump. */
async function verifyArchive(path: string, env: NodeJS.ProcessEnv | undefined): Promise<void> {
  await checkArchive(createReadStream(path));
  const tar = new TarReader(createReadStream(path));
  await tar.next();
  await tar.next();
  const work = await mkdtemp(join(tmpdir(), 'pb-verify-'));
  try {
    const dump = join(work, DUMP);
    await tar.pipeBody(createWriteStream(dump));
    await runTool('pg_restore', ['--list', dump], null, env);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/**
 * What a restore does with the archive's secrets: they already read with this server's key, they move
 * to it from the key of the archive's farm, or that key is lost and they are cleared.
 */
export type SecretsPlan = { what: 'keep' } | { what: 'move'; from: Buffer } | { what: 'clear' };

/**
 * Checks that this build can restore an archive with `manifest` into a farm whose key is `serverKey`
 * (design, sections 4 and 6.3). `archiveKey` is the key a person gave, before the one the archive may
 * carry. `withoutSecrets` says that nobody has the key, and counts only when it is needed.
 */
export function checkManifest(
  manifest: Manifest,
  serverKey: Buffer,
  options: { archiveKey?: Buffer | null; withoutSecrets?: boolean } = {},
): SecretsPlan {
  if (!isKnownMigration(manifest.lastMigration)) {
    throw new BackupRefused(
      'backup_from_newer_build',
      `The archive was made at migration ${manifest.lastMigration}, which this build does not have: it comes from a newer build. Restore it with a build at least as new.`,
    );
  }
  if (manifest.secretKeyFingerprint === keyFingerprint(serverKey)) return { what: 'keep' };
  const key =
    options.archiveKey ??
    (manifest.secretKey === undefined ? null : Buffer.from(manifest.secretKey, 'base64'));
  if (key === null) {
    if (options.withoutSecrets === true) return { what: 'clear' };
    throw new BackupRefused(
      'secret_key_needed',
      "PB_SECRET_KEY does not match the key of the archive's farm, so its printer keys and other secrets would not decrypt, and the archive does not carry its key. Use PB_SECRET_KEY of the machine the archive came from. If that key is lost, ask for a restore without the secrets.",
    );
  }
  if (keyFingerprint(key) !== manifest.secretKeyFingerprint) {
    throw new BackupRefused(
      'secret_key_mismatch',
      "The key given is not the key of the archive's farm: its printer keys and other secrets would not decrypt.",
    );
  }
  return { what: 'move', from: key };
}

/** Why the farm cannot take a restore, or null when it is empty (design, section 4). */
export async function farmNotEmpty(
  db: Kysely<Database>,
  filesDir: string,
): Promise<BackupRefused | null> {
  const contents = await inspectFarm(db);
  if (contents.state === 'holds_data') {
    return new BackupRefused(
      'farm_not_empty',
      `The farm is not empty (${contents.reason}). Only the restore command replaces it, with --replace.`,
    );
  }
  const present = (await storedFiles(filesDir)).filter((path) => path !== VOLUME_MARKER);
  if (present.length > 0) {
    return new BackupRefused(
      'farm_not_empty',
      `PB_FILES_DIR (${filesDir}) holds files: ${present.slice(0, 3).join(', ')}. A restore goes into an empty folder only.`,
    );
  }
  return null;
}

/**
 * Reads a whole archive without writing anything: the manifest, which must be `expected` when one is
 * given, the database, every path, and the end of the tar (design, 6.4). Answers the manifest.
 */
export async function checkArchive(input: Readable, expected?: Manifest): Promise<Manifest> {
  const tar = new TarReader(input);
  const manifest = await readManifest(tar);
  if (expected !== undefined && !sameManifest(manifest, expected)) {
    throw new BackupRefused(
      'backup_changed',
      'The archive is not the one the restore was started with',
    );
  }
  try {
    if ((await tar.next())?.name !== DUMP) {
      throw new BackupRefused('backup_damaged', 'The archive has no database');
    }
    for (let entry = await tar.next(); entry !== null; entry = await tar.next()) {
      filePath(entry.name);
    }
  } catch (error) {
    if (error instanceof BackupRefused) throw error;
    throw new BackupRefused('backup_damaged', (error as Error).message);
  }
  return manifest;
}

function sameManifest(a: Manifest, b: Manifest): boolean {
  return (
    a.createdAt === b.createdAt &&
    a.lastMigration === b.lastMigration &&
    a.secretKeyFingerprint === b.secretKeyFingerprint &&
    a.appVersion === b.appVersion
  );
}

/** How far a restore has come; each is announced once it is done. */
export type RestoreStep =
  /** The archive is read whole and unpacked next to the farm. */
  | 'unpacked'
  /** The archive of the farm that is replaced is written. */
  | 'copied'
  /** That archive was read back. */
  | 'verified'
  | 'set_aside'
  | 'loaded'
  | 'secrets_ready'
  /** From here the farm is the restored one, whatever happens. */
  | 'committed';

export interface RestoreOptions {
  /** The environment of the PostgreSQL tools, `process.env` by default. */
  env?: NodeJS.ProcessEnv;
  /** The key of the archive's farm when the archive does not carry it (design, 6.3). */
  archiveKey?: Buffer | null;
  /** Clears the secrets when nobody has the key they need (restore over a farm design, section 6). */
  withoutSecrets?: boolean;
  /** Given to replace a farm that holds data; without it such a farm is refused. */
  replace?: ReplaceRequest;
  /**
   * Says that a restore interrupted earlier was of this very archive, as at a start that tries its
   * pending restore again: once that one is finished there is nothing left to load.
   */
  sameArchive?: boolean;
  onStep?: (step: RestoreStep) => void | Promise<void>;
}

export interface Restored {
  manifest: Manifest;
  /** Whether a farm that held data was replaced. */
  replaced: boolean;
  /** The secrets that were cleared and have to be entered again. */
  missing: MissingSecret[];
}

/**
 * Loads an archive into the farm (design, section 4; restore over a farm design, section 4). The
 * server must be stopped. Every refusal comes before anything changes. A restore that fails before
 * its commit leaves the farm as it was, and one that is stopped after it is finished by the next start.
 */
export async function restoreFarm(
  farm: FarmLocation,
  input: Readable,
  options: RestoreOptions = {},
): Promise<Restored> {
  const tar = new TarReader(input);
  const manifest = await readManifest(tar);
  const secrets = checkManifest(manifest, farm.secretKey, options);
  const inUse = () =>
    new BackupRefused(
      'farm_in_use',
      'Something else is connected to the database: stop the server before a restore.',
    );
  // Held to the end, so no server starts halfway through.
  let lockLost = false;
  const lock = await takeServerLock(farm.databaseUrl, {
    lost: () => {
      lockLost = true;
    },
  }).catch((error: unknown) => {
    throw error instanceof ServerLockHeldError ? inUse() : error;
  });
  const db = createDatabase(farm.databaseUrl, 1);
  try {
    if ((await otherConnections(db)) > 0) throw inUse();
    const earlier = await recover(db, farm.filesDir);
    if (earlier === 'finished' && options.sameArchive === true) {
      return {
        manifest,
        replaced: (await restoreNote(db))?.replaced === true,
        missing: await missingSecrets(db),
      };
    }
    const { replaced, copyTo } = await checkFarm(db, farm, manifest, options.replace);

    const step = async (done: RestoreStep) => options.onStep?.(done);
    const name = `restore-${randomUUID()}`;
    const work = await mkdtemp(join(tmpdir(), 'pb-restore-'));
    let recovery: Recovery;
    try {
      const dump = join(work, DUMP);
      await unpack(tar, dump, stagedDir(farm.filesDir, name));
      await step('unpacked');
      if (options.replace !== undefined && copyTo !== null) {
        await copyCurrentFarm(farm, copyTo, options.replace, options.env, step);
      }
      await setAside(db);
      await step('set_aside');
      await runTool(
        'pg_restore',
        ['--no-owner', '--no-privileges', '--single-transaction', '--exit-on-error', dump],
        farm.databaseUrl,
        options.env,
      );
      await step('loaded');
      if (secrets.what === 'move') await moveSecrets(db, secrets.from, farm.secretKey);
      if (secrets.what === 'clear') await clearSecrets(db);
      await step('secrets_ready');
      if (lockLost) throw inUse();
      await commitRestore(db, { replaced, files: name });
    } catch (error) {
      // A server that took the lock meanwhile has dealt with this restore already.
      if (!lockLost) recovery = await undo(db, farm.filesDir, error as Error);
      else recovery = 'undone';
      if (recovery !== 'finished') {
        await rm(workDir(farm.filesDir, name), { recursive: true, force: true });
        throw error instanceof BackupRefused || recovery === null
          ? error
          : new Error(
              `The restore failed, and the farm is as it was: ${(error as Error).message}`,
              { cause: error },
            );
      }
    } finally {
      await rm(work, { recursive: true, force: true });
    }
    try {
      await step('committed');
      await recover(db, farm.filesDir);
    } catch (error) {
      throw new Error(
        `The database is restored, but its files are not in place yet: ${(error as Error).message}. Start the server, or run this command again: either puts them in place first.`,
        { cause: error },
      );
    }
    return { manifest, replaced, missing: await missingSecrets(db) };
  } finally {
    await db.destroy();
    await lock.release();
  }
}

/**
 * Refuses a farm this archive may not go into. Answers whether it holds data that is replaced, and
 * where its copy goes.
 */
async function checkFarm(
  db: Kysely<Database>,
  farm: FarmLocation,
  manifest: Manifest,
  replace: ReplaceRequest | undefined,
): Promise<{ replaced: boolean; copyTo: string | null }> {
  const refusal = await farmNotEmpty(db, farm.filesDir);
  if (refusal === null) return { replaced: false, copyTo: null };
  // Without migrations it is no farm: there is nothing to list, and no copy could be made of it.
  if ((await lastAppliedMigration(db)) === null) throw refusal;
  if (replace === undefined) {
    const losses = await farmLoss(db, new Date(manifest.createdAt));
    throw new BackupRefused(
      refusal.code,
      losses.length === 0 ? refusal.message : lossText(manifest.createdAt, losses),
    );
  }
  const copyTo = await checkCopyPath(replace.copyTo, farm.filesDir);
  if (!replace.whilePrinting) checkNothingRuns(await openRuns(db));
  return { replaced: true, copyTo };
}

/** Reads the archive to its end: the dump into `dump`, the files into `staged`. */
async function unpack(tar: TarReader, dump: string, staged: string): Promise<void> {
  if ((await tar.next())?.name !== DUMP) {
    throw new BackupRefused('backup_damaged', 'The archive has no database');
  }
  await tar.pipeBody(createWriteStream(dump));
  await mkdir(staged, { recursive: true });
  for (let entry = await tar.next(); entry !== null; entry = await tar.next()) {
    const target = join(staged, filePath(entry.name));
    await mkdir(dirname(target), { recursive: true });
    // Flushed, because the files they replace are deleted right after the restore.
    await tar.pipeBody(createWriteStream(target, { flush: true }));
  }
}

/** Writes the archive of the farm that is about to be replaced and reads it back. */
async function copyCurrentFarm(
  farm: FarmLocation,
  path: string,
  replace: ReplaceRequest,
  env: NodeJS.ProcessEnv | undefined,
  step: (done: RestoreStep) => Promise<void>,
): Promise<void> {
  try {
    await backupToFile(farm, path, {
      clock: replace.clock,
      ...(env === undefined ? {} : { env }),
    });
    await step('copied');
    await verifyArchive(path, env);
  } catch (error) {
    throw new Error(
      `The copy of this farm could not be made or read back, and nothing has changed: ${(error as Error).message}`,
      { cause: error },
    );
  }
  await step('verified');
}

async function moveSecrets(db: Kysely<Database>, from: Buffer, to: Buffer): Promise<void> {
  try {
    await reencryptSecrets(db, from, to);
  } catch (error) {
    throw new Error(
      `the archive's secrets could not be moved to this server's key: ${(error as Error).message}`,
    );
  }
}

/** Nothing is connected to a printer during a restore, so no entry goes for that. */
function missingSecrets(db: Kysely<Database>): Promise<MissingSecret[]> {
  return new MissingSecretRepository(db).list(() => false);
}

/** Puts the old farm back after `cause`; null when it had not been touched yet. */
async function undo(db: Kysely<Database>, filesDir: string, cause: Error): Promise<Recovery> {
  try {
    return await recover(db, filesDir);
  } catch (error) {
    throw new Error(
      `The restore failed: ${cause.message}. The farm could not be put back yet: ${(error as Error).message}. Start the server, or run this command again: either puts it back first.`,
      { cause },
    );
  }
}

async function readManifest(tar: TarReader): Promise<Manifest> {
  let value: unknown;
  try {
    if ((await tar.next())?.name !== MANIFEST) throw new Error('no manifest');
    value = JSON.parse((await tar.readBody()).toString('utf8'));
  } catch {
    throw new BackupRefused('not_a_backup', 'This is not a Plastic Barrel backup');
  }
  return parseManifest(value);
}

/** The manifest of an archive, checked; a value read from elsewhere, such as a request, too. */
export function parseManifest(value: unknown): Manifest {
  const notBackup = new BackupRefused('not_a_backup', 'This is not a Plastic Barrel backup');
  if (typeof value !== 'object' || value === null) throw notBackup;
  const manifest = value as Record<string, unknown>;
  if (manifest.format !== FORMAT) throw notBackup;
  if (manifest.formatVersion !== FORMAT_VERSION) {
    throw new BackupRefused(
      'backup_format_unknown',
      `The archive is in format ${String(manifest.formatVersion)}; this build knows format ${FORMAT_VERSION} only.`,
    );
  }
  const damaged = new BackupRefused('backup_damaged', "The archive's manifest is damaged");
  if (
    typeof manifest.lastMigration !== 'string' ||
    typeof manifest.secretKeyFingerprint !== 'string' ||
    typeof manifest.createdAt !== 'string' ||
    typeof manifest.appVersion !== 'string'
  ) {
    throw damaged;
  }
  if (manifest.secretKey !== undefined) {
    const key =
      typeof manifest.secretKey === 'string' ? Buffer.from(manifest.secretKey, 'base64') : null;
    if (
      key === null ||
      key.length !== 32 ||
      keyFingerprint(key) !== manifest.secretKeyFingerprint
    ) {
      throw new BackupRefused(
        'backup_damaged',
        "The key in the archive's manifest does not match its fingerprint",
      );
    }
  }
  return {
    format: FORMAT,
    formatVersion: FORMAT_VERSION,
    appVersion: manifest.appVersion,
    createdAt: manifest.createdAt,
    lastMigration: manifest.lastMigration,
    secretKeyFingerprint: manifest.secretKeyFingerprint,
    ...(manifest.secretKey === undefined ? {} : { secretKey: manifest.secretKey as string }),
  };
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
    throw new BackupRefused('backup_damaged', `The archive has an unsafe path ${name}`);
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
 * Runs `pg_dump` or `pg_restore` against the database, or on a file alone when it is null. The
 * password goes in `PGPASSWORD`, not on the command line, where other users of the machine could
 * read it.
 */
async function runTool(
  tool: string,
  args: string[],
  databaseUrl: string | null,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const url = databaseUrl === null ? null : new URL(databaseUrl);
  const password = url === null ? '' : decodeURIComponent(url.password);
  if (url !== null) url.password = '';
  const target = url === null ? [] : [`--dbname=${url.toString()}`];
  const child = spawn(tool, [...target, ...args], {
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
