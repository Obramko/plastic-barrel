import type { Clock } from './clock.ts';
import type { FarmHooks, PrinterView } from './hooks.ts';
import {
  CONFIG_FILE_MAX_BYTES,
  isBinaryConfigFile,
  type PrinterFile,
  PrinterFileError,
  type PrinterFileProblem,
} from './host.ts';

/** How a file differs from its last copy. */
export type ConfigFileChange = 'added' | 'changed' | 'removed';

/** Why a run copied no version of a file the printer lists. */
export type ConfigFileSkip = 'binary' | 'too_large' | 'unreadable' | 'no_answer';

/** What one backup of a printer's configuration files found (spec 4.15). */
export interface ConfigBackupRun {
  takenAt: Date;
  /** Files that differ from their last copy, in the order the printer listed them; gone ones last. */
  changes: Array<{ path: string; change: ConfigFileChange }>;
  skipped: Array<{ path: string; reason: ConfigFileSkip }>;
}

/** A new version of a configuration file; a file that is gone has neither hash nor content. */
export interface ConfigFileVersion {
  path: string;
  /** SHA-256 of the content as UTF-8, in lowercase hex; null for a removed file. */
  sha256: string | null;
  content: string | null;
  sizeBytes: number | null;
  /** When the printer says the file last changed; null for a removed file. */
  modifiedAt: Date | null;
}

export interface ConfigBackupStore {
  /** The hash of the newest version of each file of the printer; null for a file stored as gone. */
  latest(printerId: string): Promise<Map<string, string | null>>;
  /** Stores versions taken at `takenAt` and deletes all but the newest `keep` of each file. */
  save(
    printerId: string,
    takenAt: Date,
    versions: ConfigFileVersion[],
    keep: number,
  ): Promise<void>;
  /** Writes one entry to the printer's log saying these files changed. */
  logChange(printerId: string, paths: string[], at: Date): Promise<void>;
  /** Writes one entry to the printer's log saying the printer did not send these files. */
  logUnread(printerId: string, paths: string[], at: Date): Promise<void>;
}

/** Where the files are read; `FarmRuntime` is one. Null answers mean an unknown printer. */
export interface ConfigFileSource {
  configFiles(printerId: string): Promise<PrinterFile[] | null>;
  readConfigFile(printerId: string, path: string, maxBytes: number): Promise<string | null>;
}

export interface ConfigBackupSchedule {
  /** Hours between two backups of a printer that stays online. */
  intervalH: number;
  /** Versions kept of each file. */
  keepVersions: number;
}

export interface ConfigBackupDeps {
  files: ConfigFileSource;
  store: ConfigBackupStore;
  hooks: FarmHooks;
  clock: Clock;
  /** Where a failed backup that nobody waits for goes; usually the server log. */
  onError?: (error: unknown, printerId: string) => void;
  /** How often the schedule is checked; once a minute by default. */
  checkMs?: number;
}

export const DEFAULT_CONFIG_BACKUP_SCHEDULE: ConfigBackupSchedule = {
  intervalH: 24,
  keepVersions: 50,
};

const SKIP_REASON: Record<PrinterFileProblem, ConfigFileSkip> = {
  not_found: 'unreadable',
  too_large: 'too_large',
  unavailable: 'no_answer',
};

const DEFAULT_CHECK_MS = 60_000;
/** How soon a backup that left a file unread, or failed, is tried once more. */
const RETRY_MS = 3600_000;
const TAP = 'config-backups';

/** SHA-256 of the text as UTF-8, in lowercase hex. */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Keeps copies of every printer's configuration files (spec 4.15): when a printer connects, every
 * `intervalH` hours while it stays online and when someone asks. It only lists and reads files, so the
 * printer stays read-only. A version is stored only when a file's content changed.
 */
export class ConfigBackups {
  readonly #deps: ConfigBackupDeps;
  #schedule: ConfigBackupSchedule = DEFAULT_CONFIG_BACKUP_SCHEDULE;
  /** Printers online as of their last view. */
  readonly #online = new Set<string>();
  /** When each printer's last backup started, finished or not. */
  readonly #startedAt = new Map<string, Date>();
  readonly #lastRun = new Map<string, ConfigBackupRun>();
  readonly #running = new Map<string, Promise<ConfigBackupRun | null>>();
  /** Printers whose last backup left a file unread or failed, and that wait for their one retry. */
  readonly #retry = new Set<string>();
  /** Backups nobody waits for, until their errors have been reported. */
  readonly #background = new Set<Promise<void>>();
  #timer: ReturnType<typeof setInterval> | null = null;
  #started = false;
  #stopped = false;

  constructor(deps: ConfigBackupDeps) {
    this.#deps = deps;
  }

  /** Starts following printers and the schedule. Tapable has no untap, so stop only silences it. */
  start(): void {
    if (this.#started) return;
    this.#started = true;
    this.#deps.hooks.printerUpdated.tapPromise(TAP, async (view) => this.#seen(view));
    this.#deps.hooks.printerRemoved.tapPromise(TAP, async ({ id }) => {
      this.#online.delete(id);
      this.#startedAt.delete(id);
      this.#lastRun.delete(id);
      this.#retry.delete(id);
    });
    this.#timer = setInterval(() => this.tick(), this.#deps.checkMs ?? DEFAULT_CHECK_MS);
  }

  /** Stops the schedule and waits for backups that are running. */
  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
    await this.whenIdle();
  }

  /** Applies from the next check on. */
  setSchedule(schedule: ConfigBackupSchedule): void {
    this.#schedule = schedule;
  }

  /** Resolves when no backup is running. */
  async whenIdle(): Promise<void> {
    while (this.#running.size > 0 || this.#background.size > 0) {
      await Promise.allSettled([...this.#running.values(), ...this.#background]);
    }
  }

  /** The last backup of the printer that finished since the manager started, or null. */
  lastRun(printerId: string): ConfigBackupRun | null {
    return this.#lastRun.get(printerId) ?? null;
  }

  /**
   * Starts a backup of every online printer whose interval has passed since its last one, or an hour
   * when that backup left a file unread or failed and has not been tried again yet.
   */
  tick(): void {
    if (this.#stopped) return;
    const now = this.#deps.clock.now().getTime();
    const intervalMs = this.#schedule.intervalH * 3600_000;
    for (const id of this.#online) {
      const started = this.#startedAt.get(id);
      const waitMs = this.#retry.has(id) ? Math.min(intervalMs, RETRY_MS) : intervalMs;
      if (started === undefined || now - started.getTime() >= waitMs) this.#runUnwatched(id);
    }
  }

  /**
   * Backs the printer up now, or joins the backup already running. Null for a printer the farm does
   * not know; rejects with a `PrinterFileError` when the printer cannot be asked, storing nothing.
   */
  run(printerId: string): Promise<ConfigBackupRun | null> {
    const running = this.#running.get(printerId);
    if (running !== undefined) return running;
    this.#startedAt.set(printerId, this.#deps.clock.now());
    // One retry only: a file that never arrives then waits for the interval, as do its log entries.
    const retrying = this.#retry.delete(printerId);
    const incomplete = () => {
      if (!retrying) this.#retry.add(printerId);
    };
    const run = this.#take(printerId)
      .then(
        (result) => {
          if (result?.skipped.some((file) => file.reason === 'no_answer')) incomplete();
          return result;
        },
        (error: unknown) => {
          incomplete();
          throw error;
        },
      )
      .finally(() => this.#running.delete(printerId));
    this.#running.set(printerId, run);
    return run;
  }

  async #seen(view: PrinterView): Promise<void> {
    if (this.#stopped) return;
    if (view.snapshot.connection !== 'online') {
      this.#online.delete(view.id);
      return;
    }
    if (this.#online.has(view.id)) return;
    this.#online.add(view.id);
    this.#runUnwatched(view.id);
  }

  #runUnwatched(printerId: string): void {
    const task = this.run(printerId).then(
      () => {},
      (error: unknown) => this.#deps.onError?.(error, printerId),
    );
    this.#background.add(task);
    void task.then(() => this.#background.delete(task));
  }

  async #take(printerId: string): Promise<ConfigBackupRun | null> {
    const { files, store, clock } = this.#deps;
    const takenAt = clock.now();
    const listed = await files.configFiles(printerId);
    if (listed === null) return null;
    const latest = await store.latest(printerId);
    const versions: ConfigFileVersion[] = [];
    const run: ConfigBackupRun = { takenAt, changes: [], skipped: [] };

    for (const file of listed) {
      if (isBinaryConfigFile(file.path)) {
        run.skipped.push({ path: file.path, reason: 'binary' });
        continue;
      }
      if (file.sizeBytes > CONFIG_FILE_MAX_BYTES) {
        run.skipped.push({ path: file.path, reason: 'too_large' });
        continue;
      }
      let content: string | null;
      try {
        content = await files.readConfigFile(printerId, file.path, CONFIG_FILE_MAX_BYTES);
      } catch (error) {
        if (!(error instanceof PrinterFileError)) throw error;
        // A printer that went away mid-run fails the run. One that stays connected was only slow
        // with this file: the others are kept, and the file stays listed, so it never counts as
        // removed. A file that changed meanwhile waits.
        if (error.problem === 'unavailable' && !this.#online.has(printerId)) throw error;
        run.skipped.push({ path: file.path, reason: SKIP_REASON[error.problem] });
        continue;
      }
      if (content === null) return null;
      const sha256 = await sha256Hex(content);
      const previous = latest.get(file.path);
      if (previous === sha256) continue;
      versions.push({
        path: file.path,
        sha256,
        content,
        sizeBytes: new TextEncoder().encode(content).length,
        modifiedAt: file.modifiedAt,
      });
      run.changes.push({ path: file.path, change: previous == null ? 'added' : 'changed' });
    }

    // A printer that lost power counts as connected for a while yet, and its files fail one by one.
    // Only asking again tells that from a printer that was slow with them: this rejects if it is gone.
    if (run.skipped.some((file) => file.reason === 'no_answer')) {
      if ((await files.configFiles(printerId)) === null) return null;
    }

    const listedPaths = new Set(listed.map((file) => file.path));
    for (const [path, sha256] of latest) {
      if (sha256 === null || listedPaths.has(path)) continue;
      versions.push({ path, sha256: null, content: null, sizeBytes: null, modifiedAt: null });
      run.changes.push({ path, change: 'removed' });
    }

    await store.save(printerId, takenAt, versions, this.#schedule.keepVersions);
    // The first copies of a printer are no change anyone needs to hear about.
    if (latest.size > 0 && run.changes.length > 0) {
      await store.logChange(
        printerId,
        run.changes.map((change) => change.path),
        takenAt,
      );
    }
    const unread = run.skipped.filter((file) => file.reason === 'no_answer');
    if (unread.length > 0) {
      await store.logUnread(
        printerId,
        unread.map((file) => file.path),
        takenAt,
      );
    }
    this.#lastRun.set(printerId, run);
    return run;
  }
}
