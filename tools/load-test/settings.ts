/**
 * What a load run does: the fleet, how long, what happens during it and the caps. A preset in
 * `tools/load-test/presets/` holds a run that is repeated to compare, such as the one before and
 * after a fix; the command line can change any value of it for one run.
 */
import { BUSY_FARM_MIX, type FleetMix } from '@plastic-barrel/moonraker-sim';

export interface Cap {
  cpus: number;
  /** As systemd's `MemoryMax` or Docker's `--memory` takes it, such as `5632M` or `2g`. */
  memory: string;
}

export interface LoadSettings {
  minutes: number;
  printers: number;
  /** The seed of the fleet plan and of the heaters' wavering, so two runs start alike. */
  seed: number;
  mix: FleetMix;
  /** The minute the whole fleet goes off the network, or null for never. */
  darkAtMin: number | null;
  darkForMin: number;
  /** The minutes the farm page is measured on a phone. */
  phoneAtMin: number[];
  /** How much slower the phone's CPU is than this machine's. */
  cpuSlowdown: number;
  /** How often a troubled printer runs through its hardware trouble. */
  troubleCycleMin: number;
  /** Filters the phone opens the farm page with, as an address query such as `state=idle`; empty for none. */
  phoneSearch: string;
  /** The printer whose tile the phone taps, by name; empty for the first tile. */
  phoneTap: string;
  caps: { server: Cap; bot: Cap; database: Cap };
}

export const DEFAULT_SETTINGS: LoadSettings = {
  minutes: 15,
  printers: 60,
  seed: 7,
  mix: BUSY_FARM_MIX,
  darkAtMin: null,
  darkForMin: 5,
  phoneAtMin: [],
  cpuSlowdown: 4,
  troubleCycleMin: 60,
  phoneSearch: '',
  phoneTap: '',
  // A server of 4 cores and 8 GB for everything.
  caps: {
    server: { cpus: 2.5, memory: '5632M' },
    bot: { cpus: 0.5, memory: '512M' },
    database: { cpus: 1, memory: '2g' },
  },
};

export type Preset = Partial<Omit<LoadSettings, 'caps'>> & {
  caps?: Partial<LoadSettings['caps']>;
};

/** The command line's options, as `parseArgs` gives them. */
export interface LoadArgs {
  minutes?: string | undefined;
  printers?: string | undefined;
  seed?: string | undefined;
  'dark-at-min'?: string | undefined;
  'dark-for-min'?: string | undefined;
  'phone-at-min'?: string[] | undefined;
  'cpu-slowdown'?: string | undefined;
  'trouble-cycle-min'?: string | undefined;
  'phone-search'?: string | undefined;
  'phone-tap'?: string | undefined;
}

export function resolveSettings(preset: Preset, args: LoadArgs): LoadSettings {
  for (const key of Object.keys(preset)) {
    if (!(key in DEFAULT_SETTINGS)) throw new Error(`Unknown preset setting: ${key}`);
  }
  const merged: LoadSettings = {
    ...DEFAULT_SETTINGS,
    ...preset,
    caps: { ...DEFAULT_SETTINGS.caps, ...preset.caps },
  };
  const number = (value: string | undefined, fallback: number) =>
    value === undefined ? fallback : Number(value);
  return {
    ...merged,
    minutes: number(args.minutes, merged.minutes),
    printers: number(args.printers, merged.printers),
    seed: number(args.seed, merged.seed),
    darkAtMin: args['dark-at-min'] === undefined ? merged.darkAtMin : Number(args['dark-at-min']),
    darkForMin: number(args['dark-for-min'], merged.darkForMin),
    phoneAtMin:
      args['phone-at-min'] === undefined || args['phone-at-min'].length === 0
        ? merged.phoneAtMin
        : args['phone-at-min'].map(Number),
    cpuSlowdown: number(args['cpu-slowdown'], merged.cpuSlowdown),
    troubleCycleMin: number(args['trouble-cycle-min'], merged.troubleCycleMin),
    phoneSearch: args['phone-search'] ?? merged.phoneSearch,
    phoneTap: args['phone-tap'] ?? merged.phoneTap,
  };
}
