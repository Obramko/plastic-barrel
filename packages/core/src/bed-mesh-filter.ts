import { type BedMeshReading, matricesEqual } from './bed-level.ts';

/** Whether a bed mesh update counts as a fresh quick mesh, and why not when it does not. */
export type MeshVerdict =
  | { record: true }
  | { record: false; reason: 'empty' | 'own_run' | 'same_as_previous' | 'saved_profile' };

/**
 * Decides whether a bed mesh update from a printer is a fresh quick mesh.
 *
 * The printer reports `probed_matrix` on a probe and also when a profile is loaded, cleared or
 * restored at start-up, so the update alone does not say what happened. The checks run in order:
 * no points at all (a cleared mesh), the farm's own measurement running, the same points as the
 * previous quick mesh of this printer (a loaded profile, since a real probe is noisy), and the same
 * points as any profile saved before the mesh changed (a copied profile describes no bed). The state
 * before matters: Klipper saves a freshly probed mesh into a profile at once, so the profiles read
 * afterwards would always contain it. A mesh probed while the printer is idle counts as a quick mesh
 * like any other.
 */
export function classifyMeshUpdate(
  reading: BedMeshReading,
  context: { previousQuick: number[][] | null; ownRunActive: boolean },
): MeshVerdict {
  if (reading.matrix.flat().length === 0) return { record: false, reason: 'empty' };
  if (context.ownRunActive) return { record: false, reason: 'own_run' };
  if (context.previousQuick !== null && matricesEqual(reading.matrix, context.previousQuick)) {
    return { record: false, reason: 'same_as_previous' };
  }
  if (Object.values(reading.savedProfiles).some((saved) => matricesEqual(reading.matrix, saved))) {
    return { record: false, reason: 'saved_profile' };
  }
  return { record: true };
}
