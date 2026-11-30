/**
 * A farm's worth of simulated printers for load tests and local runs: a plan of who does what, then
 * the printers themselves, driven one step at a time.
 */
import { MoonrakerSim } from './sim.ts';

/** What a printer of the fleet does when it starts. */
export type FleetRole = 'printing' | 'paused' | 'fault' | 'offline' | 'troubled' | 'idle';

/** The share of the fleet in each role but `idle`, which takes the rest. */
export type FleetMix = Record<Exclude<FleetRole, 'idle'>, number>;

/**
 * A working farm by day: most printers print, a few wait for a new spool, one or two are shut down
 * or unplugged, one runs hot, and the rest stand free for the scheduler.
 */
export const BUSY_FARM_MIX: FleetMix = {
  printing: 0.6,
  paused: 0.05,
  fault: 0.03,
  offline: 0.03,
  troubled: 0.03,
};

export interface FleetPrinter {
  name: string;
  role: FleetRole;
  /** How long its print takes, in seconds; 0 for a printer that does not print at the start. */
  printS: number;
  /** How far into that print it is at the start, in seconds. */
  printedS: number;
}

const CAT_NAMES = [
  'Luna',
  'Tom',
  'Ginger',
  'Smudge',
  'Whiskers',
  'Mittens',
  'Socks',
  'Tabby',
  'Pumpkin',
  'Shadow',
  'Biscuit',
  'Pepper',
] as const;

/** Print lengths of the cat toy catalog, in hours: feather clips to a scratching post base. */
const PRINT_HOURS = [1.5, 1.75, 2.5, 4, 7, 12] as const;

/** A small seeded generator, so a plan and a run repeat exactly. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * Plans a fleet of `count` printers named after cats. Each role gets its share of the mix, rounded,
 * and at least one printer when its share is above zero and the fleet has room; `idle` takes the
 * rest. The roles are spread over the fleet rather than grouped. The same count, mix and seed give the same
 * plan.
 */
export function planFleet(
  count: number,
  options: { mix?: FleetMix; seed?: number } = {},
): FleetPrinter[] {
  const mix = options.mix ?? BUSY_FARM_MIX;
  const next = random(options.seed ?? 7);
  const shares = Object.entries(mix) as Array<[FleetRole, number]>;
  const idleShare = 1 - shares.reduce((sum, [, share]) => sum + share, 0);
  const roles: FleetRole[] = [];
  // One of each role first, idle too while the mix leaves it a share, then each role's share.
  for (const [role, share] of [...shares, ['idle', idleShare] as [FleetRole, number]]) {
    if (share > 0 && roles.length < count) roles.push(role);
  }
  for (const [role, share] of shares) {
    const more = Math.round(share * count) - 1;
    for (let i = 0; i < more && roles.length < count; i++) roles.push(role);
  }
  while (roles.length < count) roles.push('idle');
  // Spread the roles: a shuffle with the seeded generator.
  for (let i = roles.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [roles[i], roles[j]] = [roles[j] as FleetRole, roles[i] as FleetRole];
  }
  const width = String(count).length;
  return roles.map((role, index) => {
    const prints = role === 'printing' || role === 'paused' || role === 'troubled';
    const hours = PRINT_HOURS[Math.floor(next() * PRINT_HOURS.length)] ?? 4;
    const printS = prints ? hours * 3600 : 0;
    const catName = CAT_NAMES[index % CAT_NAMES.length] ?? 'Cat';
    return {
      name: `${catName} ${String(index + 1).padStart(width, '0')}`,
      role,
      printS,
      printedS: prints ? Math.round(next() * printS * 0.9) : 0,
    };
  });
}

export interface FleetMember {
  plan: FleetPrinter;
  sim: MoonrakerSim;
}

export interface Fleet {
  printers: FleetMember[];
  /**
   * Moves every printer `seconds` on: prints progress and end, heaters settle, and a hot nozzle or
   * bed wavers by a few tenths of a degree, as a real one does, so each printing printer reports
   * changes all the time. The troubled printers run through their hardware trouble once a cycle.
   */
  step(seconds: number): void;
  /** Takes every printer off the network at once, or brings every one back but the unplugged. */
  setOffline(offline: boolean): void;
  stop(): Promise<void>;
}

const NOZZLE_C = 215;
const BED_C = 60;

/**
 * Starts the planned printers on 127.0.0.1, on ports from `basePort` up or on free ports without
 * it, with their clocks at `now`.
 */
export async function startFleet(
  plan: FleetPrinter[],
  options: {
    apiKey: string;
    basePort?: number;
    now: Date;
    seed?: number;
    /** How often a troubled printer runs through its trouble; an hour by default. */
    troubleCycleS?: number;
  },
): Promise<Fleet> {
  const printers: FleetMember[] = [];
  const next = random(options.seed ?? 11);
  try {
    for (const [index, entry] of plan.entries()) {
      const sim = await MoonrakerSim.start({
        apiKey: options.apiKey,
        ...(options.basePort === undefined ? {} : { port: options.basePort + index }),
      });
      printers.push({ plan: entry, sim });
      sim.setTime(options.now);
      sim.setHeatRate('heater_bed', 2);
      sim.setHeatRate('extruder', 5);
      prepare(sim, entry);
    }
  } catch (error) {
    await Promise.all(printers.map(({ sim }) => sim.stop()));
    throw error;
  }
  let elapsedS = 0;
  let dark = false;
  return {
    printers,
    step(seconds) {
      elapsedS += seconds;
      for (const { plan: entry, sim } of printers) {
        if (entry.role === 'troubled') trouble(sim, elapsedS, options.troubleCycleS ?? 3600);
        sim.tick(seconds);
        if (!dark) waver(sim, next);
        sim.sampleTemperatures(seconds);
      }
    },
    setOffline(offline) {
      dark = offline;
      for (const { plan: entry, sim } of printers) {
        sim.setOffline(offline || entry.role === 'offline');
      }
    },
    async stop() {
      await Promise.all(printers.map(({ sim }) => sim.stop()));
    },
  };
}

function prepare(sim: MoonrakerSim, entry: FleetPrinter): void {
  if (entry.printS > 0) {
    const file = `${entry.name} cat toys.gcode`;
    sim.files.put(file, new TextEncoder().encode('; cat toys\nG28\nG1 X10 Y10\n'));
    sim.setFileMetadata(file, { estimated_time: entry.printS });
    sim.startPrint(file);
    sim.setStatus({
      extruder: { temperature: NOZZLE_C, target: NOZZLE_C, power: 0.4 },
      heater_bed: { temperature: BED_C, target: BED_C, power: 0.3 },
    });
    sim.tick(entry.printedS);
  }
  if (entry.role === 'paused') sim.setFilament(false);
  if (entry.role === 'fault') {
    sim.setKlippy('shutdown', 'Lost communication with MCU "mcu"');
  }
  if (entry.role === 'offline') sim.setOffline(true);
  if (entry.role === 'troubled') {
    sim.setWarnings(['Unparsed config option "purr" detected in section [server]']);
  }
}

/**
 * One cycle of hardware trouble: the host heats up for the first fifth, a stepper driver overheats
 * in the second tenth after that, and the voltage dips in the second half's first tenth.
 */
function trouble(sim: MoonrakerSim, elapsedS: number, cycleS: number): void {
  const at = (Math.floor(elapsedS) % cycleS) / cycleS;
  sim.setHost({
    cpuTemp: at < 0.2 ? 50 + (at / 0.2) * 40 : 50,
    // A Raspberry Pi keeps the "since boot" bits after the dip.
    throttledBits: at >= 0.5 && at < 0.6 ? 0x50005 : elapsedS >= cycleS / 2 ? 0x50000 : 0,
  });
  sim.setDriverStatus('stepper_x', at >= 0.3 && at < 0.4 ? { otpw: 1 } : {});
}

/**
 * A print's start G-code heats the nozzle, and a hot heater never holds a steady reading: a few
 * tenths of a degree around its target.
 */
function waver(sim: MoonrakerSim, next: () => number): void {
  const status = sim.status();
  const printing = status.print_stats?.state === 'printing';
  const patch: Record<string, Record<string, unknown>> = {};
  for (const name of ['extruder', 'heater_bed'] as const) {
    const heater = status[name] as { temperature?: number; target?: number } | undefined;
    if (heater === undefined) continue;
    let target = heater.target ?? 0;
    if (printing && name === 'extruder' && target === 0) {
      target = NOZZLE_C;
      patch[name] = { target, temperature: NOZZLE_C };
      continue;
    }
    const temperature = heater.temperature ?? 0;
    if (target <= 0 || Math.abs(temperature - target) > 2) continue;
    patch[name] = { temperature: Math.round((target + (next() - 0.5) * 0.6) * 100) / 100 };
  }
  if (Object.keys(patch).length > 0) sim.setStatus(patch);
}
