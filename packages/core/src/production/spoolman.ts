import { parseHex } from './colour.ts';
import type { SpoolCorrection } from './spool-weight.ts';

/** A filament as the farm's Spoolman lists it (M2a spec 2.4). */
export interface SpoolmanFilament {
  /** Spoolman's id of the filament, as text. */
  id: string;
  name: string;
  /** The maker's name; null when Spoolman has none. */
  vendor: string | null;
  material: string;
  /** The colour as `#rrggbb`; null for none, and for a multi-colour filament. */
  colourHex: string | null;
  /**
   * The colour of a see-through filament, whose Spoolman hex has an alpha part, as `#rrggbb`; its
   * `colourHex` stays null. Null or left out for any other filament.
   */
  translucentHex?: string | null;
  /** Spoolman's `multi_color_hexes` as `#rrggbb` values in spool order; null for a single colour. */
  multiColourHexes: string[] | null;
  /** Spoolman's `multi_color_direction`; null for a single colour. */
  multiColourKind: 'coaxial' | 'longitudinal' | null;
  /** g/cm³; null when Spoolman has none. Left out by lists that do not carry it. */
  density?: number | null;
  /** The filament's diameter in millimetres; null when Spoolman has none. Left out by lists that do not carry it. */
  diameterMm?: number | null;
}

/** A correction with the name of its printer, which is null where the printer is. */
export interface NamedSpoolCorrection extends SpoolCorrection {
  printerName: string | null;
}

/** A spool as the farm's Spoolman lists it. */
export interface SpoolmanStockSpool {
  id: string;
  filamentId: string;
  /** Grams left, corrected for the printers it was on where the farm can; null when unknown. */
  remainingG: number | null;
  /** Grams used from it as Spoolman counts them; 0 for a new spool. */
  usedG: number;
  /** Grams on it when it was new; null when Spoolman does not say. Left out by lists that do not carry it. */
  wholeG?: number | null;
  /** Grams left as Spoolman has them. Left out where `remainingG` is that number. */
  spoolmanG?: number | null;
  /** Why `remainingG` is not Spoolman's; null or left out while it is. */
  correction?: NamedSpoolCorrection | null;
  /** Spoolman's `first_used` and `last_used`; null when it has none. Left out by lists that do not carry them. */
  firstUsedAt?: Date | null;
  lastUsedAt?: Date | null;
  /** When it was registered in Spoolman; null when Spoolman does not say. */
  registeredAt: Date | null;
  /** The spool's comment in Spoolman; null when it has none. Left out by lists that do not carry it. */
  comment?: string | null;
}

/**
 * Whether the farm has a Spoolman and how it answered the last time it was asked: `rejected` when it
 * refused the login or the password.
 */
export type SpoolmanStatus = 'unconfigured' | 'available' | 'unavailable' | 'rejected';

/**
 * The farm's one Spoolman (M2a plan R2), read directly and cached. A port: the server reads it over
 * HTTP, tests give a fake.
 */
export interface SpoolmanDirectory {
  status(): SpoolmanStatus;
  /** Null when the farm has no Spoolman or it was never reached. */
  filaments(): Promise<SpoolmanFilament[] | null>;
  /** Spools that are not archived; null as above. */
  spools(): Promise<SpoolmanStockSpool[] | null>;
}

/**
 * A multi-colour filament's colours from Spoolman's `multi_color_hexes` (codes joined by commas) and
 * `multi_color_direction`; null for a single colour.
 */
export function multiColourOf(
  hexes: unknown,
  direction: unknown,
): { hexes: string[]; kind: 'coaxial' | 'longitudinal' } | null {
  if (typeof hexes !== 'string') return null;
  const parsed = hexes
    .split(',')
    .map((hex) => parseHex(hex))
    .filter((hex): hex is string => hex !== null);
  if (parsed.length === 0) return null;
  return { hexes: parsed, kind: direction === 'longitudinal' ? 'longitudinal' : 'coaxial' };
}
