import type { Clock, RepackStatus } from '@plastic-barrel/core';
import {
  type FilePolicy,
  FileStorageError,
  type FileStore,
  GCODE_KIND,
  type RepackTarget,
} from '@plastic-barrel/db';

type Run = NonNullable<RepackStatus['run']>;

export interface RepackDeps {
  files: Pick<FileStore, 'repackList' | 'pendingRepack' | 'repack'>;
  target: () => Promise<RepackTarget>;
  clock: Clock;
  changed: (status: RepackStatus) => void;
  /** Hears why a file failed, or a status that could not be read (with an empty `sha256`). */
  onError: (error: unknown, sha256: string) => void;
}

export class RepackRunningError extends Error {}
export class NothingToRepackError extends Error {}

/** The form the farm's settings want stored gcode files in. */
export async function repackTarget(policy: FilePolicy): Promise<RepackTarget> {
  return {
    mediaTypes: policy.compressibleMediaTypes,
    level: await policy.compressionLevel(GCODE_KIND),
  };
}

/**
 * Brings stored files in line with the settings, one at a time, in the background (gcode compression
 * design, section 5). Nothing about a run is stored: a restart ends it, and what is left shows as
 * still out of line.
 */
export class RepackService {
  readonly #deps: RepackDeps;
  #state: RepackStatus['state'] = 'idle';
  #run: Run | null = null;
  #working: Promise<void> | null = null;
  #abort = new AbortController();

  constructor(deps: RepackDeps) {
    this.#deps = deps;
  }

  async status(): Promise<RepackStatus> {
    const pending = await this.#deps.files.pendingRepack(await this.#deps.target());
    return { state: this.#state, pending, run: this.#run };
  }

  /** Starts a run over what is out of line now; the run keeps that list and that target. */
  async start(): Promise<RepackStatus> {
    if (this.#state !== 'idle') throw new RepackRunningError('Repacking is already running');
    this.#state = 'running';
    try {
      const target = await this.#deps.target();
      const list = await this.#deps.files.repackList(target);
      if (list.length === 0) throw new NothingToRepackError('Every stored file is in line');
      this.#run = {
        doneFiles: 0,
        totalFiles: list.length,
        doneBytes: 0,
        totalBytes: list.reduce((sum, file) => sum + file.sizeBytes, 0),
        failedFiles: 0,
        etaSeconds: null,
        stopped: null,
      };
      this.#abort = new AbortController();
      this.#working = this.#work(list, target);
    } catch (error) {
      this.#state = 'idle';
      throw error;
    }
    return this.status();
  }

  /** Stops the run after the file it is on. */
  cancel(): void {
    if (this.#state !== 'running') return;
    this.#state = 'cancelling';
    void this.#tell();
  }

  /** Ends the run without finishing the file it is on, which stays as it was; for a shutdown. */
  async stop(): Promise<void> {
    this.cancel();
    this.#abort.abort();
    await this.#working;
  }

  async #work(
    list: Array<{ sha256: string; sizeBytes: number }>,
    target: RepackTarget,
  ): Promise<void> {
    const startedAt = this.#deps.clock.now().getTime();
    let stopped: Run['stopped'] = 'finished';
    await this.#tell();
    for (const file of list) {
      if (this.#state === 'cancelling') {
        stopped = 'cancelled';
        break;
      }
      let failed = false;
      try {
        await this.#deps.files.repack(file.sha256, target, this.#abort.signal);
      } catch (error) {
        if (this.#abort.signal.aborted) {
          stopped = 'cancelled';
          break;
        }
        if (error instanceof FileStorageError && error.code === 'storage_full') {
          stopped = 'storage_full';
          break;
        }
        this.#deps.onError(error, file.sha256);
        failed = true;
      }
      this.#advance(file.sizeBytes, failed, startedAt);
      await this.#tell();
    }
    if (this.#run !== null) this.#run = { ...this.#run, etaSeconds: null, stopped };
    this.#state = 'idle';
    await this.#tell();
  }

  #advance(bytes: number, failed: boolean, startedAt: number): void {
    const run = this.#run;
    if (run === null) return;
    const doneBytes = run.doneBytes + bytes;
    const elapsed = (this.#deps.clock.now().getTime() - startedAt) / 1000;
    this.#run = {
      ...run,
      doneFiles: run.doneFiles + (failed ? 0 : 1),
      failedFiles: run.failedFiles + (failed ? 1 : 0),
      doneBytes,
      etaSeconds:
        doneBytes === 0 ? null : Math.ceil((elapsed * (run.totalBytes - doneBytes)) / doneBytes),
    };
  }

  async #tell(): Promise<void> {
    try {
      this.#deps.changed(await this.status());
    } catch (error) {
      this.#deps.onError(error, '');
    }
  }
}
