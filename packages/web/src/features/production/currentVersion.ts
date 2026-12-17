import type { Plate } from './queries.ts';

/**
 * The version new work of the plate uses, as the server names it: the one a person marked as
 * current, else the newest that can print; null when none can.
 */
export function currentVersion(plate: Plate): Plate['versions'][number] | null {
  return plate.versions.find((version) => version.id === plate.currentVersionId) ?? null;
}

/** The current version, else the newest: what a plate's facts are read from when none can print. */
export function shownVersion(plate: Plate): Plate['versions'][number] | undefined {
  return currentVersion(plate) ?? plate.versions.at(-1);
}
