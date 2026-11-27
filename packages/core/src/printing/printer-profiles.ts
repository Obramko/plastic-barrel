import type { ProfileMode } from '../catalog.ts';

/** What `printsProfiles` reads of a printer profile. */
export interface ProfileForPrinting {
  id: string;
  modelId: string;
  mode: ProfileMode;
  variant: string | null;
  nozzleDiameters: readonly number[];
}

function sameNozzles(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((diameter, index) => diameter === b[index]);
}

/**
 * The profiles whose plates a printer prints (IDEX spec 3.4): its own profile and, when that is a
 * single-mode one, the copy and mirror profiles of the same model with the same nozzle variant and
 * diameters. Tiger on "Cat Tower 500 0.4 nozzle" prints the plates of its 0.4 copy and mirror
 * profiles too, and none of the 0.6 ones. Its own profile first, then the rest in the order given;
 * none without a profile, and only its own when `profiles` does not hold it.
 */
export function printsProfiles(
  profileId: string | null,
  profiles: readonly ProfileForPrinting[],
): string[] {
  if (profileId === null) return [];
  const own = profiles.find((profile) => profile.id === profileId);
  if (own === undefined || own.mode !== 'single') return [profileId];
  const modes = profiles.filter(
    (profile) =>
      profile.mode !== 'single' &&
      profile.modelId === own.modelId &&
      profile.variant === own.variant &&
      sameNozzles(profile.nozzleDiameters, own.nozzleDiameters),
  );
  return [own.id, ...modes.map((profile) => profile.id)];
}
