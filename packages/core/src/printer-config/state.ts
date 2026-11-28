import type { FarmConfigFile, LiveVariable, SwitchSensorConfig } from './file.ts';
import type { MergedKlipperConfig } from './overrides.ts';

/** What the farm reads from a Klipper printer about its config file (F213 design 3.4). */
export interface FarmConfigFacts {
  switchSensors: SwitchSensorConfig[];
  /** The version of the file Klipper loaded (`_PB_CONFIG`); null when it loaded none. */
  loadedVersion: string | null;
  /** The live values Klipper holds now, by `<macro>.<variable>`; a macro it lacks is missing. */
  loadedLive: Record<string, number>;
  /** Whether `printer.cfg` has the `[include plastic-barrel.cfg]` line. */
  includeLine: boolean;
  /** The file on the printer now; null when there is none. */
  fileText: string | null;
  /** Klipper's merged raw config (`configfile.config`), the farm's file included once loaded. */
  config: MergedKlipperConfig;
}

/**
 * Where a printer's file stands: Klipper has not loaded it and nothing includes it; it is included
 * (or Klipper loaded another version) and waits for a restart; or Klipper runs this version.
 */
export type FarmConfigState = 'not_included' | 'restart_needed' | 'up_to_date';

export interface FarmConfigPlan {
  /** Whether the file on the printer differs from what it should hold. */
  write: boolean;
  /** The live values to set now, without a restart (design 3.5). */
  set: LiveVariable[];
  state: FarmConfigState;
}

/** What to do about a printer's file, from what it has and what it should have. */
export function farmConfigPlan(facts: FarmConfigFacts, file: FarmConfigFile): FarmConfigPlan {
  const set = file.live.filter((live) => {
    const loaded = facts.loadedLive[`${live.macro}.${live.variable}`];
    return loaded !== undefined && loaded !== live.value;
  });
  let state: FarmConfigState = 'not_included';
  if (facts.loadedVersion === file.version) state = 'up_to_date';
  else if (facts.loadedVersion !== null || facts.includeLine) state = 'restart_needed';
  return { write: facts.fileText !== file.text, set, state };
}
