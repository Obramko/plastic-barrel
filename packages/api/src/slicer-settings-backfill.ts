import { setImmediate } from 'node:timers/promises';
import type { Clock } from '@plastic-barrel/core';
import type { FileStore, PlateVersionSettingsRepository } from '@plastic-barrel/db';
import { readStoredGcode } from './uploads.ts';

export interface SlicerSettingsBackfillDeps {
  versionSettings: Pick<PlateVersionSettingsRepository, 'missing' | 'put'>;
  files: Pick<FileStore, 'stat' | 'open'>;
  clock: Clock;
  /** Hears why a version's file could not be read; the pass goes on with the next. */
  onError: (error: unknown, versionId: string | null) => void;
}

/**
 * Gives the versions stored before slicer settings were kept their settings, read from their stored
 * originals (plate version slicer settings design, "Data"). It reads one file at a time and yields
 * between files. A version that has a row is skipped, so a pass that was stopped, or failed on a file,
 * starts over where it left at the next start. Versions whose files are gone are not read.
 */
export class SlicerSettingsBackfill {
  readonly #deps: SlicerSettingsBackfillDeps;
  #abort = new AbortController();
  #running: Promise<number> | null = null;

  constructor(deps: SlicerSettingsBackfillDeps) {
    this.#deps = deps;
  }

  /** Runs a pass in the background; its failures go to `onError`. */
  start(): void {
    this.#running ??= this.run().catch((error: unknown) => {
      this.#deps.onError(error, null);
      return 0;
    });
  }

  /** Stops the pass, mid-file too, and waits for it. */
  async stop(): Promise<void> {
    this.#abort.abort(new Error('The slicer settings pass was stopped'));
    await this.#running;
  }

  /** Reads every version that lacks settings now; answers how many it filled. */
  async run(): Promise<number> {
    const { versionSettings, files, clock, onError } = this.#deps;
    const signal = this.#abort.signal;
    let filled = 0;
    for (const { versionId, sha256 } of await versionSettings.missing()) {
      if (signal.aborted) break;
      try {
        const file = await files.stat(sha256);
        if (file === null) continue;
        const analysis = await readStoredGcode(files, file, signal);
        await versionSettings.put(versionId, analysis.settings, clock.now());
        filled += 1;
      } catch (error) {
        if (signal.aborted) break;
        onError(error, versionId);
      }
      // Requests and the farm go first.
      await setImmediate();
    }
    return filled;
  }
}
