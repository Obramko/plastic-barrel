import type { LIGHT_CONTROLS } from '../settings.ts';

/**
 * How the manager switches a light: through a Klipper output pin, a Klipper LED strip, a pair of
 * Klipper macros, a Moonraker power device, a WLED strip that Moonraker knows, or a WLED strip
 * addressed directly over HTTP. What each kind needs is in {@link LightParams}.
 */
export type LightKind =
  | 'klipper_pin'
  | 'klipper_led'
  | 'klipper_macro'
  | 'moonraker_power'
  | 'moonraker_wled'
  | 'wled_http';

/** What a person asked of a light: `auto` leaves it to the manager, `on` and `off` force it. */
export type LightMode = 'auto' | 'on' | 'off';

/**
 * Who is in charge of a light (camera light spec, section 6). `together`: the manager turns on a
 * light it finds off and turns it off again afterwards, but leaves a light the printer turned on;
 * `manager`: the manager owns the light, so it is off after the last lease; `enforced`: the manager
 * owns it and checks it every 30 seconds, correcting whatever differs from what it wants.
 */
export type LightControl = (typeof LIGHT_CONTROLS)[number];

/** How bright and in which colour a light shines when it is on. */
export interface LightLevel {
  /** From 1 to 100. */
  brightnessPct: number;
  /** A colour as `#rrggbb`, or null for white. */
  colour: string | null;
}

/** The values a light may carry itself; one it leaves out comes from the printer's settings. */
export interface LightTuning {
  /** How long to wait after switching the light on before the camera takes its picture. */
  onDelayS: number;
  /** How long the light stays on after the last viewer left. */
  offGraceS: number;
  control: LightControl;
  level: LightLevel;
}

/**
 * The address of a light, whose shape follows its {@link LightKind}: `klipper_pin` takes a `pin`
 * (such as `case_light`), `klipper_led` a `led`, `klipper_macro` an `onMacro` and an `offMacro`,
 * `moonraker_power` a `device`, `moonraker_wled` a `strip`, and `wled_http` an `address`.
 */
export type LightParams =
  | { pin: string }
  | { led: string }
  | { onMacro: string; offMacro: string }
  | { device: string }
  | { strip: string }
  | { address: string };

/**
 * A light as one layer of configuration states it: a printer model, a profile or a single printer.
 * Layers are merged by `name`, and the last layer to name a light wins as a whole.
 */
export interface LightDescriptor {
  /** Unique per printer, such as `Head` or `Frame`. */
  name: string;
  kind: LightKind;
  params: LightParams;
  /**
   * The cameras this light shines for, by camera name. Empty means every camera of the printer; a
   * list names only those cameras.
   */
  cameras: string[];
  /** True in a later layer to remove a light that an earlier layer added. */
  disabled: boolean;
  tuning: Partial<LightTuning>;
}

/**
 * A light that several printers share, such as one strip over a row of printers, stored as its own
 * record. Its `printerIds` is the full list of printers it serves.
 */
export interface SharedLight {
  /** The record id. */
  id: string;
  name: string;
  kind: LightKind;
  params: LightParams;
  cameras: string[];
  tuning: Partial<LightTuning>;
  /** Every printer the light serves, such as Mittens and Whiskers. */
  printerIds: string[];
  /** The printer whose software switches the light, or null when no printer drives it. */
  drivingPrinterId: string | null;
}

/** A light as it applies to one printer after the layers are merged. */
export interface ResolvedLight {
  /** `${printerId}:${name}` for a light of one printer, the record id for a shared light. */
  id: string;
  /** The printers this light serves: just one for an own light, the whole list for a shared one. */
  printerIds: string[];
  shared: boolean;
  name: string;
  kind: LightKind;
  params: LightParams;
  cameras: string[];
  tuning: Partial<LightTuning>;
  /**
   * The printer whose software switches the light: the printer itself for an own light, the
   * record's choice for a shared one; null when no printer drives it (WLED over HTTP).
   */
  drivingPrinterId: string | null;
}

/**
 * The lights of one printer: its own, merged by name from the model, then the profile, then the
 * printer, where a later layer replaces an earlier light of the same name and `disabled: true`
 * removes it; plus every shared light that lists the printer.
 */
export function resolveLights(input: {
  printerId: string;
  model: LightDescriptor[];
  profile: LightDescriptor[];
  printer: LightDescriptor[];
  shared: SharedLight[];
}): ResolvedLight[] {
  const merged = new Map<string, LightDescriptor>();
  for (const layer of [input.model, input.profile, input.printer]) {
    for (const light of layer) {
      merged.set(light.name, light);
    }
  }
  const own: ResolvedLight[] = [...merged.values()]
    .filter((light) => !light.disabled)
    .map((light) => ({
      id: `${input.printerId}:${light.name}`,
      printerIds: [input.printerId],
      shared: false,
      name: light.name,
      kind: light.kind,
      params: light.params,
      cameras: light.cameras,
      tuning: light.tuning,
      drivingPrinterId: light.kind === 'wled_http' ? null : input.printerId,
    }));
  const shared: ResolvedLight[] = input.shared
    .filter((light) => light.printerIds.includes(input.printerId))
    .map((light) => ({
      id: light.id,
      printerIds: light.printerIds,
      shared: true,
      name: light.name,
      kind: light.kind,
      params: light.params,
      cameras: light.cameras,
      tuning: light.tuning,
      drivingPrinterId: light.kind === 'wled_http' ? null : light.drivingPrinterId,
    }));
  return [...own, ...shared];
}

/**
 * The lights that shine for one camera of a printer. A light with no cameras listed shines for
 * every camera; a light that names cameras shines only for those. A camera the printer does not
 * have gets no light, and neither does a light whose named cameras are all missing.
 */
export function lightsFor(
  lights: ResolvedLight[],
  printerId: string,
  camera: string,
  cameraNames: string[],
): ResolvedLight[] {
  if (!cameraNames.includes(camera)) {
    return [];
  }
  return lights.filter(
    (light) =>
      light.printerIds.includes(printerId) &&
      (light.cameras.length === 0 || light.cameras.includes(camera)),
  );
}

/**
 * Whether a light names cameras and the printer has none of them, so it lights nothing. A client
 * shows this as a "no matching camera" note.
 */
export function lightCamerasMissing(light: ResolvedLight, cameraNames: string[]): boolean {
  return light.cameras.length > 0 && !light.cameras.some((name) => cameraNames.includes(name));
}
