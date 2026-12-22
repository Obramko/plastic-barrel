import {
  callSafely,
  type FarmHooks,
  nextChangeSlot,
  type PrintRun,
  type RunSpoolChange,
} from '@plastic-barrel/core';
import type {
  ColourRepository,
  PartRepository,
  PlateRepository,
  PrintRunRepository,
} from '@plastic-barrel/db';

export interface PauseChangeDeps {
  plates: Pick<PlateRepository, 'version'>;
  colours: Pick<ColourRepository, 'getProfile'>;
  parts: Pick<PartRepository, 'get'>;
}

/** What a run waits for at a filament change, as a person needs to read it (M2b spec 6.1). */
export interface PauseChangeDetails {
  /** Which change, from 0, of `total`. */
  index: number;
  total: number;
  toSlot: number;
  /** The filament profile of that slot; null when the version has no such slot. */
  profile: { id: string; name: string; material: string } | null;
  /** The colours of the parts that slot prints, by name. */
  roles: string[];
  grams: number | null;
}

/** What the run at a change needs next; null for a run that waits for no change. */
export async function pauseChangeDetails(
  deps: PauseChangeDeps,
  run: PrintRun,
): Promise<PauseChangeDetails | null> {
  if (!run.atChange || run.state !== 'paused' || run.versionId === null) return null;
  const version = await deps.plates.version(run.versionId);
  if (version === null) return null;
  const toSlot = nextChangeSlot(run, version);
  const slot = version.slots.find((candidate) => candidate.slot === toSlot);
  const profile = slot === undefined ? null : await deps.colours.getProfile(slot.filamentProfileId);
  const roles = await Promise.all(
    version.roles
      .filter((role) => role.slot === toSlot)
      .map(async ({ partId, roleId }) => {
        const part = await deps.parts.get(partId);
        return part?.roles.find((role) => role.id === roleId)?.name ?? null;
      }),
  );
  return {
    index: run.changesPassed,
    total: version.pauseChanges.length,
    toSlot,
    profile:
      profile === null ? null : { id: profile.id, name: profile.name, material: profile.material },
    roles: [...new Set(roles.filter((name) => name !== null))],
    grams: slot?.grams ?? null,
  };
}

/** What a person put in at a filament change: a spool of Spoolman, or filament entered by hand. */
export type PutIn =
  | { spoolId: string; filamentId: string | null; manual: null }
  | { spoolId: null; filamentId: null; manual: NonNullable<RunSpoolChange['manual']> };

/**
 * Records what a person put in for the slot the run's filament change leads to; false, and nothing
 * recorded, for a run that waits for no change.
 */
export async function pickForChange(
  deps: {
    plates: Pick<PlateRepository, 'version'>;
    runs: Pick<PrintRunRepository, 'pickForChange'>;
    hooks: Pick<FarmHooks, 'runChanged'>;
    onHookError: (error: unknown, tap: string) => void;
  },
  run: PrintRun,
  put: PutIn,
  now: Date,
): Promise<boolean> {
  if (!run.atChange || run.state !== 'paused' || run.versionId === null) return false;
  const version = await deps.plates.version(run.versionId);
  if (version === null) return false;
  const change = { slot: nextChangeSlot(run, version), at: now, ...put };
  await deps.runs.pickForChange(run.id, change, run.reachedAt.paused ?? now);
  await callSafely(
    deps.hooks.runChanged,
    { runId: run.id, printerId: run.printerId },
    deps.onHookError,
  );
  return true;
}

/** What to load, in words that need no translation: "Cat PLA Pink (ears)". */
export function loadText(details: PauseChangeDetails): string {
  const what = details.profile?.name ?? `slot ${details.toSlot + 1}`;
  return details.roles.length === 0 ? what : `${what} (${details.roles.join(', ')})`;
}
