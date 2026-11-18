import {
  brightness255,
  brightnessPct,
  type LightDriver,
  type LightLevel,
  LightMissingError,
  levelRgb,
  type ResolvedLight,
  rgbColour,
} from '@plastic-barrel/core';
import type { GcodeStep } from './write-guard.ts';

/** The Klipper objects behind a printer's lights, as the adapter found them when Klipper was ready. */
export interface LightObjects {
  /** Pins by name: the object to query (`output_pin case_light`) and whether it takes PWM. */
  pins: Map<string, { object: string; pwm: boolean }>;
  /** LEDs by name: the object to query (`neopixel toolhead`) and the channels it has. */
  leds: Map<string, { object: string; channels: LedChannels }>;
  macros: string[];
}

/**
 * The channels a Klipper LED has: red, green and blue, white alone, or all four. An LED with only
 * some of red, green and blue counts as red, green and blue; Klipper ignores a channel it has no
 * pin for.
 */
export type LedChannels = 'rgb' | 'white' | 'rgbw';

/** What a light driver needs of the adapter; every write in it passes the write guard. */
export interface LightPort {
  objects(): LightObjects;
  /** Sends typed steps as one `printer.gcode.script`. */
  steps(steps: GcodeStep[]): Promise<void>;
  /** `printer.objects.query` for these objects. */
  query(objects: Record<string, string[] | null>): Promise<Record<string, Record<string, unknown>>>;
  /**
   * Moonraker's power devices with their state, read now; null when Moonraker is known to have no
   * `power` component. A component list not known yet counts as having it, so the read decides.
   */
  devices(): Promise<Array<{ device: string; status: string }> | null>;
  powerDevice(device: string, action: 'on' | 'off'): Promise<void>;
  /** Moonraker's WLED strips with their state and brightness, read now; null as for `devices`. */
  strips(): Promise<Record<string, { status: string; brightness: number }> | null>;
  wledStrip(strip: string, action: 'on' | 'off', brightness?: number): Promise<void>;
}

/** The light a printer was told about is not one it has. */
export class LightNotFoundError extends LightMissingError {
  constructor(name: string) {
    super(`${name} not found on this printer`, name);
  }
}

const FULL: LightLevel = { brightnessPct: 100, colour: null };

/**
 * The printer's entry for a name, matched without regard to case, with the printer's own spelling:
 * Klipper looks commands' names up as they are written, so the line carries that spelling.
 */
function find<T>(names: Map<string, T>, name: string): [string, T] {
  const lower = name.toLowerCase();
  for (const [candidate, value] of names) {
    if (candidate.toLowerCase() === lower) return [candidate, value];
  }
  throw new LightNotFoundError(name);
}

function param(light: ResolvedLight, key: string): string {
  const value = (light.params as Record<string, unknown>)[key];
  if (typeof value !== 'string') throw new Error(`The light ${light.name} has no ${key}`);
  return value;
}

/** A unit value rounded to what Klipper is told, so a read compares with what was sent. */
function unit(value: number): number {
  return Math.min(1, Math.max(0, Math.round(value * 10_000) / 10_000));
}

function pinDriver(port: LightPort, pin: string): LightDriver {
  return {
    async read() {
      const [, { object, pwm }] = find(port.objects().pins, pin);
      const value = Number((await port.query({ [object]: ['value'] }))[object]?.value ?? 0);
      if (!(value > 0)) return { on: false, level: null };
      if (!pwm) return { on: true, level: null };
      return {
        on: true,
        level: { brightnessPct: Math.max(1, Math.round(Math.min(1, value) * 100)), colour: null },
      };
    },
    async set(state) {
      const [name, { pwm }] = find(port.objects().pins, pin);
      const level = state.level ?? FULL;
      const value = !state.on ? 0 : pwm ? unit(level.brightnessPct / 100) : 1;
      await port.steps([{ kind: 'set_pin', pin: name, value }]);
    },
  };
}

/**
 * An LED drives only the channels it has. Plain light goes to the white channel where there is one;
 * a colour goes to red, green and blue, and an LED with white alone takes only the colour's
 * brightness. Each command names one kind of channel, as `SET_LED` sets the others to 0.
 */
function ledDriver(port: LightPort, led: string): LightDriver {
  return {
    takesColour() {
      try {
        return find(port.objects().leds, led)[1].channels !== 'white';
      } catch {
        // Before Klipper was ready, or a name the printer lacks: nothing is known yet.
        return null;
      }
    },
    async read() {
      const [, { object, channels }] = find(port.objects().leds, led);
      const data = (await port.query({ [object]: ['color_data'] }))[object]?.color_data;
      const first = Array.isArray(data) && Array.isArray(data[0]) ? (data[0] as unknown[]) : [];
      const [red, green, blue, white] = [0, 1, 2, 3].map((index) => Number(first[index] ?? 0)) as [
        number,
        number,
        number,
        number,
      ];
      const peak = channels === 'white' ? 0 : Math.max(red, green, blue);
      const plain = channels === 'rgb' ? 0 : white;
      if (plain > 0 && plain >= peak) {
        return {
          on: true,
          level: { brightnessPct: Math.max(1, Math.round(plain * 100)), colour: null },
        };
      }
      if (!(peak > 0)) return { on: false, level: null };
      const scale = 255 / peak;
      return {
        on: true,
        level: {
          brightnessPct: Math.max(1, Math.round(peak * 100)),
          colour: rgbColour([red * scale, green * scale, blue * scale]),
        },
      };
    },
    async set(state) {
      const [name, { channels }] = find(port.objects().leds, led);
      const level = state.level ?? FULL;
      if (channels === 'white' || (channels === 'rgbw' && (!state.on || level.colour === null))) {
        const white = state.on ? unit(level.brightnessPct / 100) : 0;
        await port.steps([{ kind: 'set_led_white', led: name, white }]);
        return;
      }
      const [red, green, blue] = state.on
        ? levelRgb(level).map((value) => unit((value / 255) * (level.brightnessPct / 100)))
        : [0, 0, 0];
      await port.steps([
        { kind: 'set_led', led: name, red: red ?? 0, green: green ?? 0, blue: blue ?? 0 },
      ]);
    },
  };
}

function macroDriver(port: LightPort, onMacro: string, offMacro: string): LightDriver {
  return {
    async read() {
      return null;
    },
    async set(state) {
      const wanted = state.on ? onMacro : offMacro;
      const macro = port
        .objects()
        .macros.find((name) => name.toLowerCase() === wanted.toLowerCase());
      if (macro === undefined) throw new LightNotFoundError(wanted);
      await port.steps([{ kind: 'run_macro', macro }]);
    },
  };
}

function powerDriver(port: LightPort, device: string): LightDriver {
  return {
    async read() {
      const found = (await port.devices())?.find((entry) => entry.device === device);
      if (found === undefined) throw new LightNotFoundError(device);
      return { on: found.status === 'on', level: null };
    },
    async set(state) {
      // Asked first, so a device the printer does not have is "not found", not a refused write.
      if (!(await port.devices())?.some((entry) => entry.device === device)) {
        throw new LightNotFoundError(device);
      }
      await port.powerDevice(device, state.on ? 'on' : 'off');
    },
  };
}

function stripDriver(port: LightPort, strip: string): LightDriver {
  return {
    async read() {
      const found = (await port.strips())?.[strip];
      if (found === undefined) throw new LightNotFoundError(strip);
      if (found.status !== 'on') return { on: false, level: null };
      return { on: true, level: { brightnessPct: brightnessPct(found.brightness), colour: null } };
    },
    async set(state) {
      if ((await port.strips())?.[strip] === undefined) throw new LightNotFoundError(strip);
      if (!state.on) {
        await port.wledStrip(strip, 'off');
        return;
      }
      await port.wledStrip(strip, 'on', brightness255((state.level ?? FULL).brightnessPct));
    },
  };
}

/**
 * The driver for a light the printer switches itself (camera light spec, section 3), or null for
 * WLED over HTTP, which the printer does not reach. Brightness maps 1-100 % to 0-1 for a PWM pin
 * and an LED and to 1-255 for a WLED strip; a pin without PWM, a macro and a power device are only
 * on or off. Moonraker's WLED call takes no colour, so a strip ignores it.
 */
export function createLightDriver(port: LightPort, light: ResolvedLight): LightDriver | null {
  switch (light.kind) {
    case 'klipper_pin':
      return pinDriver(port, param(light, 'pin'));
    case 'klipper_led':
      return ledDriver(port, param(light, 'led'));
    case 'klipper_macro':
      return macroDriver(port, param(light, 'onMacro'), param(light, 'offMacro'));
    case 'moonraker_power':
      return powerDriver(port, param(light, 'device'));
    case 'moonraker_wled':
      return stripDriver(port, param(light, 'strip'));
    case 'wled_http':
      return null;
  }
}
