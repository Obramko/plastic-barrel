import { type Clock, effectiveSettings } from '@plastic-barrel/core';
import type {
  SettingsRepository,
  VersionCleanupPreview,
  VersionCleanupRepository,
} from '@plastic-barrel/db';

const DAY_MS = 24 * 3600_000;

export interface VersionFileCleanupDeps {
  versions: Pick<VersionCleanupRepository, 'preview' | 'clean'>;
  settings: Pick<SettingsRepository, 'farm'>;
  clock: Clock;
}

/** Lets the sliced files and slicer projects of old plate versions go as the farm settings say (12.4ba). */
export class VersionFileCleanup {
  readonly #deps: VersionFileCleanupDeps;

  constructor(deps: VersionFileCleanupDeps) {
    this.#deps = deps;
  }

  /** What these numbers would take now, on or off; one left out is the farm's own. */
  async preview(rule: { keep?: number; days?: number } = {}): Promise<VersionCleanupPreview> {
    const farm = effectiveSettings(await this.#deps.settings.farm(), {});
    return this.#deps.versions.preview({
      keep: rule.keep ?? farm.versionFilesKeep,
      before: this.#daysAgo(rule.days ?? farm.versionFilesKeepDays),
    });
  }

  /** One cleanup, with the switch on; returns how many versions lost their files. */
  async run(): Promise<number> {
    const farm = effectiveSettings(await this.#deps.settings.farm(), {});
    if (farm.versionFilesCleanup !== 'on') return 0;
    return this.#deps.versions.clean(
      { keep: farm.versionFilesKeep, before: this.#daysAgo(farm.versionFilesKeepDays) },
      this.#deps.clock.now(),
    );
  }

  #daysAgo(days: number): Date {
    return new Date(this.#deps.clock.now().getTime() - days * DAY_MS);
  }
}
