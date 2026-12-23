/**
 * Backup and restore from the web app (backup and restore design, section 6): the download, the
 * checks before an archive is uploaded, and the hand-over of a checked archive to the next start.
 */
import type { Readable, Writable } from 'node:stream';
import type { Clock } from '@plastic-barrel/core';
import { type Database, type MissingSecret, MissingSecretRepository } from '@plastic-barrel/db';
import type { Kysely } from 'kysely';
import {
  BackupRefused,
  backupFarm,
  checkArchive,
  checkManifest,
  type FarmLocation,
  farmNotEmpty,
  type Manifest,
  parseManifest,
} from './farm-backup.ts';
import { type RestoreOutcome, stagePendingRestore } from './pending-restore.ts';

/** How long the server waits after a checked archive before it restarts, so the page reads it. */
export const RESTART_DELAY_MS = 5000;

/** A request the farm's state refuses: one download or one restore at a time. */
export class BackupBusy extends Error {
  readonly code: 'backup_running' | 'restore_running';

  constructor(code: 'backup_running' | 'restore_running', message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * What a restore was opened with: the archive's manifest and the key its secrets need, if any, or that
 * they are cleared because nobody has it.
 */
export interface PreparedRestore {
  manifest: Manifest;
  archiveKey: Buffer | null;
  withoutSecrets: boolean;
}

/** Whether the farm can take a restore, and how the last one at this start went. */
export interface RestoreState {
  refusal: BackupRefused | null;
  waiting: boolean;
  outcome: RestoreOutcome | null;
}

export class FarmBackups {
  readonly #farm: FarmLocation;
  readonly #db: Kysely<Database>;
  readonly #missing: MissingSecretRepository;
  readonly #clock: Clock;
  readonly #env: NodeJS.ProcessEnv | undefined;
  readonly #outcome: RestoreOutcome | null;
  readonly #restart: () => void;
  readonly #restartDelayMs: number;
  #downloading = false;
  #staged = false;

  constructor(deps: {
    farm: FarmLocation;
    /** The server's own database, to see whether the farm is empty. */
    db: Kysely<Database>;
    clock: Clock;
    /** The environment of `pg_dump`, `process.env` by default. */
    env?: NodeJS.ProcessEnv;
    /** How the restore at this start went, null when there was none. */
    outcome: RestoreOutcome | null;
    /** Stops the server so that it starts again; the restore runs at that start. */
    restart: () => void;
    restartDelayMs?: number;
  }) {
    this.#farm = deps.farm;
    this.#db = deps.db;
    this.#missing = new MissingSecretRepository(deps.db);
    this.#clock = deps.clock;
    this.#env = deps.env;
    this.#outcome = deps.outcome;
    this.#restart = deps.restart;
    this.#restartDelayMs = deps.restartDelayMs ?? RESTART_DELAY_MS;
  }

  /** The archive's file name: `plastic-barrel-<yyyymmdd>-<hhmm>.tar`, in UTC. */
  fileName(): string {
    const stamp = this.#clock.now().toISOString();
    return `plastic-barrel-${stamp.slice(0, 10).replaceAll('-', '')}-${stamp.slice(11, 16).replace(':', '')}.tar`;
  }

  /**
   * Writes the archive of the farm to `out`, one download at a time: a second one throws at once,
   * before anything is written.
   */
  download(out: Writable, withKey: boolean): Promise<void> {
    if (this.#downloading) {
      throw new BackupBusy('backup_running', 'Another download of the farm is still running');
    }
    this.#downloading = true;
    return backupFarm(this.#farm, out, {
      clock: this.#clock,
      withKey,
      ...(this.#env === undefined ? {} : { env: this.#env }),
    }).finally(() => {
      this.#downloading = false;
    });
  }

  outcome(): RestoreOutcome | null {
    return this.#outcome;
  }

  async state(): Promise<RestoreState> {
    return {
      refusal: await farmNotEmpty(this.#db, this.#farm.filesDir),
      waiting: this.#staged,
      outcome: this.#outcome,
    };
  }

  /** The secrets a restore had to clear and nobody has entered yet. */
  missingSecrets(connected: (printerId: string) => boolean): Promise<MissingSecret[]> {
    return this.#missing.list(connected);
  }

  hideMissingSecrets(): Promise<void> {
    return this.#missing.hide();
  }

  /**
   * Checks a restore before any byte of the archive is sent: the manifest the page read from the
   * file, the farm, and the key (design, 6.3). `secretKey` is the old server's `PB_SECRET_KEY`, and
   * `withoutSecrets` says that it is lost.
   */
  async prepare(
    manifest: unknown,
    secretKey: string | null,
    withoutSecrets: boolean,
  ): Promise<PreparedRestore> {
    this.#notWaiting();
    const parsed = parseManifest(manifest);
    const plan = checkManifest(parsed, this.#farm.secretKey, {
      archiveKey: decodeKey(secretKey),
      withoutSecrets,
    });
    const refusal = await farmNotEmpty(this.#db, this.#farm.filesDir);
    if (refusal !== null) throw refusal;
    return {
      manifest: parsed,
      archiveKey: plan.what === 'move' ? plan.from : null,
      withoutSecrets: plan.what === 'clear',
    };
  }

  /**
   * Takes the uploaded archive: reads all of it, checks the farm once more and moves the file to
   * where the next start restores it, then restarts the server after a short wait.
   */
  async accept(
    source: Readable,
    path: string,
    prepared: PreparedRestore,
  ): Promise<{ createdAt: string; appVersion: string; acceptedAt: string; restartInMs: number }> {
    this.#notWaiting();
    const manifest = await checkArchive(source, prepared.manifest);
    const refusal = await farmNotEmpty(this.#db, this.#farm.filesDir);
    if (refusal !== null) throw refusal;
    this.#notWaiting();
    this.#staged = true;
    try {
      await stagePendingRestore(this.#farm.filesDir, path, prepared);
    } catch (error) {
      this.#staged = false;
      throw error;
    }
    setTimeout(() => this.#restart(), this.#restartDelayMs).unref();
    return {
      createdAt: manifest.createdAt,
      appVersion: manifest.appVersion,
      acceptedAt: this.#clock.now().toISOString(),
      restartInMs: this.#restartDelayMs,
    };
  }

  #notWaiting(): void {
    if (this.#staged) {
      throw new BackupBusy(
        'restore_running',
        'An archive waits for the server to restart and restore it',
      );
    }
  }
}

/** The key a person typed: `PB_SECRET_KEY` of the archive's server, base64 of 32 bytes. */
function decodeKey(text: string | null): Buffer | null {
  if (text === null) return null;
  const key = Buffer.from(text.trim(), 'base64');
  if (key.length !== 32) {
    throw new BackupRefused(
      'secret_key_mismatch',
      'The key is not a PB_SECRET_KEY: it must be base64 of 32 bytes',
    );
  }
  return key;
}
