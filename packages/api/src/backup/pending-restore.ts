/**
 * A restore the web app asked for runs at the next start of the server, before anything else opens
 * the database (backup and restore design, 6.4). The archive waits in `PB_FILES_DIR/tmp/`, on the
 * volume it came in on, so moving it there is a rename.
 */
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BackupRefused, type FarmLocation, type RefusalCode, restoreFarm } from './farm-backup.ts';

const ARCHIVE = 'archive.tar';
const REQUEST = 'request.json';

/** What `request.json` holds; one written before an upgrade has no `withoutSecrets`. */
interface Request {
  archiveKey: string | null;
  withoutSecrets?: boolean;
}

/** How a restore at start went; the server keeps it until it stops. */
export interface RestoreOutcome {
  state: 'restored' | 'failed';
  finishedAt: Date;
  /** When the archive was made, once its manifest was read. */
  archiveCreatedAt: string | null;
  /** Why it failed, when the restore refused the archive or the farm; null otherwise. */
  code: RefusalCode | null;
  message: string | null;
}

export function pendingRestoreDir(filesDir: string): string {
  return join(filesDir, 'tmp', 'restore-pending');
}

/**
 * Moves an archive the server has checked to where the next start finds it, with the key of the
 * archive's farm when the archive's secrets need one (null otherwise), or word that nobody has it. The
 * request is written last: a start finds it only when the archive is in place.
 */
export async function stagePendingRestore(
  filesDir: string,
  archive: string,
  secrets: { archiveKey: Buffer | null; withoutSecrets: boolean },
): Promise<void> {
  const dir = pendingRestoreDir(filesDir);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await rename(archive, join(dir, ARCHIVE));
  const request: Request = {
    archiveKey: secrets.archiveKey?.toString('base64') ?? null,
    withoutSecrets: secrets.withoutSecrets,
  };
  await writeFile(join(dir, REQUEST), JSON.stringify(request), { mode: 0o600 });
}

/**
 * Runs the pending restore, if there is one, and removes it whatever the outcome, so a failed one
 * is not tried at every start. Answers null when none was waiting.
 */
export async function runPendingRestore(
  farm: FarmLocation,
  options: { clock: { now(): Date }; env?: NodeJS.ProcessEnv },
): Promise<RestoreOutcome | null> {
  const dir = pendingRestoreDir(farm.filesDir);
  let request: Request;
  try {
    request = JSON.parse(await readFile(join(dir, REQUEST), 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
  try {
    const { manifest } = await restoreFarm(farm, createReadStream(join(dir, ARCHIVE)), {
      ...(options.env === undefined ? {} : { env: options.env }),
      archiveKey: request.archiveKey === null ? null : Buffer.from(request.archiveKey, 'base64'),
      withoutSecrets: request.withoutSecrets === true,
      sameArchive: true,
    });
    return {
      state: 'restored',
      finishedAt: options.clock.now(),
      archiveCreatedAt: manifest.createdAt,
      code: null,
      message: null,
    };
  } catch (error) {
    return {
      state: 'failed',
      finishedAt: options.clock.now(),
      archiveCreatedAt: null,
      code: error instanceof BackupRefused ? error.code : null,
      message: (error as Error).message,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
