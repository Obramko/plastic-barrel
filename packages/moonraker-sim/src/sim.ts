import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import { K1_PREPARATION_MACROS, type KlippyState, parseKlipperConfig } from '@plastic-barrel/core';
import { type WebSocket, WebSocketServer } from 'ws';
import { SimFiles } from './files.ts';
import { type HeaterStatus, SimHeaters } from './heaters.ts';

type ObjectState = Record<string, Record<string, unknown>>;
type Subscription = Record<string, string[] | null>;

interface Connection {
  socket: WebSocket;
  identified: boolean;
  authorized: boolean;
  subscription: Subscription | null;
}

class RpcError extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

/** How many console lines Moonraker keeps (`gcode_store_size`). */
const GCODE_STORE_SIZE = 1000;

/** What `printer.gcode.help` says of the commands the simulator runs, in Klipper's words. */
const GCODE_HELP: Readonly<Record<string, string>> = {
  BED_MESH_CALIBRATE: 'Perform Mesh Bed Leveling',
  BED_MESH_CLEAR: 'Clear the Mesh so no z-adjustment is made',
  FIRMWARE_RESTART: 'Restart firmware, host, and reload config',
  HELP: 'Report the list of available extended G-Code commands',
  RESTART: 'Reload config file and restart host software',
  SAVE_CONFIG: 'Overwrite config file and restart',
  SET_FAN_SPEED: 'Sets the speed of a fan',
  SET_GCODE_OFFSET: 'Set a virtual offset to g-code positions',
  SET_HEATER_TEMPERATURE: 'Sets a heater temperature',
  SET_PRESSURE_ADVANCE: 'Set pressure advance parameters',
  SET_VELOCITY_LIMIT: 'Set printer velocity limits',
  STATUS: 'Report the printer status',
  TURN_OFF_HEATERS: 'Turn off all heaters',
};
/** Commands that only set a number nothing in the simulator shows. */
const QUIET_COMMANDS: ReadonlySet<string> = new Set([
  'M204',
  'M220',
  'M221',
  'M400',
  'SET_PRESSURE_ADVANCE',
  'SET_VELOCITY_LIMIT',
]);
const RESTART_STARTUP_S = 3;
const RESTART_READY_S = 7;
const BOARDS_SHUT_DOWN = "Can not update MCU 'mcu' config as it is shutdown";

/** Names of the Raspberry Pi throttle bits, as Moonraker reports them in `flags`. */
const THROTTLE_FLAGS: Array<[number, string]> = [
  [0, 'Under-Voltage Detected'],
  [1, 'Frequency Capped'],
  [2, 'Currently Throttled'],
  [3, 'Temperature Limit Active'],
  [16, 'Previously Under-Volted'],
  [17, 'Previously Frequency Capped'],
  [18, 'Previously Throttled'],
  [19, 'Previously Temperature Limited'],
];

/** The host side of the simulated printer: its CPU, throttle bits and start time. */
export interface SimHost {
  cpuTemp: number | null;
  /** Share of the CPU in use, 0 to 100; every core reports the same. */
  cpuUsage: number;
  throttledBits: number;
  /** When the host started, in Unix seconds; a new value is a reboot. */
  bootedAtS: number;
}

/** How many one-second samples the temperature store keeps, as Moonraker does by default. */
const STORE_S = 1200;

/** How long the simulated host has been up when `machine.proc_stats` is read. */
const UPTIME_S = 3600;

/** Methods the simulator answers. Anything else gets JSON-RPC error -32601. */
/** How long a job runs in `tick` seconds when its file has no `estimated_time`. */
const DEFAULT_JOB_LENGTH_S = 600;
/** Longer than any simulated heater takes to its target. */
const HEAT_UP_S = 3600;
/** The object of the stock start macro of `addPrintPreparation`. */
const START_PRINT = 'gcode_macro START_PRINT';
const DEFAULT_MAX_TEMP_C = 300;
const HISTORY_STATUS = { complete: 'completed', cancelled: 'cancelled', error: 'error' } as const;

/** Where the simulator's own clock starts, in Unix seconds; `tick` moves it, `setTime` sets it. */
const CLOCK_START_S = 1_793_080_000;

/** How many jobs `server.history.list` returns when it is not told, as Moonraker does. */
const DEFAULT_HISTORY_LIMIT = 50;

/** The statuses Moonraker's job history gives a job. */
export type SimJobStatus =
  | 'in_progress'
  | 'completed'
  | 'cancelled'
  | 'error'
  | 'klippy_shutdown'
  | 'klippy_disconnect'
  | 'interrupted'
  | 'server_exit';

/** A job to put into the simulated history without running it; see `addHistoryJob`. */
export interface SimHistoryJob {
  filename: string;
  status: SimJobStatus;
  startedAt: Date;
  /** Null for a job that has not ended, or that Moonraker never saw end. */
  endedAt: Date | null;
  /** How long it printed, pauses left out (`print_duration`); 0 when not given. */
  printedS?: number;
  /** Filament it extruded, in millimetres (`filament_used`); 0 when not given. */
  filamentMm?: number;
  /** Spoolman's spools set during it, listed as Moonraker's `spool_ids` auxiliary data; none when left out. */
  spoolIds?: number[];
}

/** A job started through `printer.print.start`, as `server.history.list` reports it. */
interface SimJob {
  id: string;
  filename: string;
  status: SimJobStatus;
  /** When the job began, in Unix seconds of the simulator's clock. */
  startedS: number;
  /** When it ended; null while it runs. */
  endedS: number | null;
  printedS: number;
  lengthS: number;
  /** Filament a job put into the history extruded; null for one started here, which counts its own. */
  filamentMm: number | null;
  /** The Spoolman spools set during the job, in order; null for a printer without Spoolman. */
  spoolIds: number[] | null;
  /** Where the file changes filament, in order, from the job's place on; see `pauseStops`. */
  pauses: Array<{ time: number; file: number }>;
  /** Null for a job without loops, whose place in the file is its print time. */
  loops: SimLoops | null;
}

/** Where a job with loops stands in its file, as Klipper's `[sdcard_loop]` moves it. */
interface SimLoops {
  marks: LoopMark[];
  /** The mark it comes to next. */
  next: number;
  /** Its place in the file, in seconds of `lengthS`. */
  placeS: number;
  /** The loops it is in, the innermost last: where each goes back to, and the passes left. */
  open: Array<{ next: number; share: number; left: number }>;
  /** The longest loop, which holds the plate and all its filament, and how often it went back. */
  plate: { from: number; to: number; done: number } | null;
}

/** A line of a file that opens a loop, closes one or asks to end them all, at its share of the file. */
type LoopMark = { share: number } & (
  | { kind: 'begin'; count: number }
  | { kind: 'end' }
  | { kind: 'desist' }
);

/**
 * The loops of a file, by Klipper's own commands or the `M808` macro of its sample macros. A count
 * of 0 has no end.
 */
function loopMarks(bytes: Uint8Array | null): LoopMark[] {
  if (bytes === null) return [];
  const marks: LoopMark[] = [];
  let read = 0;
  for (const line of Buffer.from(bytes).toString('latin1').split('\n')) {
    read += line.length + 1;
    const share = Math.min(1, read / bytes.length);
    const code = line.replace(/;.*/, '').trim().toUpperCase();
    const begin = /^(?:M808\s*L|SDCARD_LOOP_BEGIN\s+COUNT=)\s*(\d*)$/.exec(code);
    if (begin !== null) marks.push({ kind: 'begin', share, count: Number(begin[1]) });
    else if (/^(?:M808|SDCARD_LOOP_END)$/.test(code)) marks.push({ kind: 'end', share });
    else if (/^(?:M808\s*K|SDCARD_LOOP_DESIST)$/.test(code)) marks.push({ kind: 'desist', share });
  }
  return marks;
}

function loopsOf(marks: LoopMark[]): SimLoops | null {
  if (marks.length === 0) return null;
  let plate: SimLoops['plate'] = null;
  const begins: number[] = [];
  for (const mark of marks) {
    if (mark.kind === 'begin') begins.push(mark.share);
    const from = mark.kind === 'end' ? begins.pop() : undefined;
    if (from === undefined) continue;
    if (plate === null || mark.share - from > plate.to - plate.from) {
      plate = { from, to: mark.share, done: 0 };
    }
  }
  return { marks, next: 0, placeS: 0, open: [], plate };
}

/**
 * Where a file stops for a filament change: at each `M600`, its share of the job's time, from the
 * last `M73 P` or else the line, and its share of the file, which `virtual_sdcard.progress` counts.
 */
function pauseStops(bytes: Uint8Array | null): Array<{ time: number; file: number }> {
  if (bytes === null) return [];
  const lines = Buffer.from(bytes).toString('latin1').split('\n');
  const stops: Array<{ time: number; file: number }> = [];
  let told: number | null = null;
  let read = 0;
  lines.forEach((line, index) => {
    read += line.length + 1;
    const percent = /^M73\s.*P(\d+)/.exec(line);
    if (percent?.[1] !== undefined) told = Number(percent[1]) / 100;
    if (/^M600\b/.test(line)) {
      stops.push({ time: told ?? index / lines.length, file: read / bytes.length });
    }
  });
  return stops;
}

/** An object a file defines, as Klipper lists it: `center` and `polygon` only when the line gives them. */
interface DefinedObject {
  name: string;
  center?: [number, number];
  polygon?: Array<[number, number]>;
}

/**
 * The objects a file defines with `EXCLUDE_OBJECT_DEFINE NAME=… CENTER=x,y POLYGON=[[x,y],…]`, in
 * order, upper case as Klipper keeps them.
 */
function definedObjects(bytes: Uint8Array | null): DefinedObject[] {
  if (bytes === null) return [];
  return Buffer.from(bytes)
    .toString('latin1')
    .split('\n')
    .flatMap((raw) => definedObject(raw.trim()) ?? []);
}

/** The object one `EXCLUDE_OBJECT_DEFINE NAME=…` line defines; null for another line. */
function definedObject(line: string): DefinedObject | null {
  const name = objectNameOf(line, 'EXCLUDE_OBJECT_DEFINE');
  if (name === null) return null;
  const object: DefinedObject = { name: name.toUpperCase() };
  const center = /\bCENTER=(-?[\d.]+),(-?[\d.]+)/.exec(line);
  if (center !== null) object.center = [Number(center[1]), Number(center[2])];
  const polygon = /\bPOLYGON=(\[.*\])/.exec(line);
  if (polygon?.[1] !== undefined) {
    try {
      object.polygon = JSON.parse(polygon[1]) as Array<[number, number]>;
    } catch {
      // Klipper refuses such a line; the simulator keeps the object without its outline.
    }
  }
  return object;
}

/** The `NAME=` of a command line such as `EXCLUDE_OBJECT NAME="feather clip A"`; null for another command. */
function objectNameOf(line: string, command: string): string | null {
  const match = new RegExp(`^${command}\\s.*?\\bNAME=(?:"([^"]*)"|'([^']*)'|(\\S+))`).exec(line);
  return match === null ? null : (match[1] ?? match[2] ?? match[3] ?? null);
}

/** The `exclude_object` status object of a printer with no print: nothing defined, nothing skipped. */
function excludeObjectState(objects: DefinedObject[] = []): ObjectState[string] {
  return {
    objects,
    excluded_objects: [],
    current_object: null,
  };
}

/** A nozzle's heater object: `extruder`, `extruder1`… */
const NOZZLE = /^extruder\d*$/;

/** The name `SET_HEATER_TEMPERATURE` knows a heater object by. */
function heaterId(objectName: string): string {
  return objectName.replace(/^heater_generic /, '');
}

/** The methods Klipper runs through its G-code queue, which wait behind a long command. */
const QUEUED_BEHIND_GCODE: ReadonlySet<string> = new Set([
  'printer.print.cancel',
  'printer.print.pause',
  'printer.print.resume',
  'printer.gcode.script',
]);

const METHODS = new Set([
  'server.connection.identify',
  'server.info',
  'printer.info',
  'printer.objects.list',
  'printer.objects.query',
  'printer.objects.subscribe',
  'server.files.metadata',
  'server.webcams.list',
  'server.webcams.post_item',
  'server.webcams.delete_item',
  'server.database.get_item',
  'server.database.post_item',
  'server.temperature_store',
  'server.gcode_store',
  'printer.gcode.help',
  'machine.proc_stats',
  'machine.system_info',
  'server.files.list',
  'server.files.get_directory',
  'server.files.move',
  'server.files.delete_file',
  'server.history.list',
  'printer.print.start',
  'printer.print.cancel',
  'printer.print.pause',
  'printer.print.resume',
  'printer.emergency_stop',
  'printer.restart',
  'printer.firmware_restart',
  'server.spoolman.get_spool_id',
  'server.spoolman.proxy',
  'server.spoolman.post_spool_id',
  'printer.gcode.script',
  'machine.device_power.devices',
  'machine.device_power.post_device',
  'machine.wled.strips',
  'machine.wled.post_strip',
]);

/** The settings Klipper reports for an LED section with these channels. */
function ledSettings(section: string, channels: 'rgb' | 'white' | 'rgbw'): Record<string, unknown> {
  if (section === 'neopixel')
    return { pin: 'PB0', color_order: [channels === 'rgbw' ? 'GRBW' : 'GRB'] };
  if (section !== 'led') return { data_pin: 'PB0', clock_pin: 'PB1' };
  const pins: Record<string, string> = {};
  if (channels !== 'white')
    Object.assign(pins, { red_pin: 'PB0', green_pin: 'PB1', blue_pin: 'PB2' });
  if (channels !== 'rgb') pins.white_pin = 'PB3';
  return pins;
}

/**
 * The lights a simulated printer has: Klipper pins, LEDs and macros, and Moonraker power devices and
 * WLED strips. A printer with devices lists the `power` component, one with strips `wled`.
 */
export interface SimLights {
  /** Pins by name; `pwm_tool` pins always take PWM. Values start at 0. */
  pins?: Record<string, { pwm: boolean; section?: 'output_pin' | 'pwm_tool' }>;
  /**
   * LEDs by name, with their Klipper section and the channels they have, red, green and blue when
   * not given; colours start at 0. The channels show in the section's settings as Klipper reports
   * them: the colour pins of a `led`, the colour order of a `neopixel`.
   */
  leds?: Record<
    string,
    { section: 'led' | 'neopixel' | 'dotstar'; channels?: 'rgb' | 'white' | 'rgbw' }
  >;
  /** `gcode_macro` names; running one only records it. */
  macros?: string[];
  /** Power devices by name, off at the start. */
  devices?: Record<string, { type?: string; lockedWhilePrinting?: boolean }>;
  /** WLED strips by name, off at the start. */
  strips?: string[];
}

interface SimLightState {
  pins: Map<string, { pwm: boolean; section: string }>;
  leds: Map<string, string>;
  macros: string[];
  devices: Map<string, { type: string; lockedWhilePrinting: boolean; on: boolean }>;
  strips: Map<string, { on: boolean; brightness: number }>;
}

/** A spool in the simulated Spoolman, with the fields of Spoolman's spool the adapter reads. */
export interface SimSpool {
  id: number;
  /** Spoolman's filament id; 1 when left out. */
  filamentId?: number;
  material: string;
  /** Hex digits without `#`, as Spoolman keeps them. */
  colourHex: string;
  remainingG: number;
  initialG: number;
  /** Archived spools are left out of a list unless it asks for them. */
  archived?: boolean;
  /** When Spoolman registered the spool, as its ISO time; a fixed time when left out. */
  registered?: string;
  /** The filament's name; left out of the answer when not given. */
  filamentName?: string;
  /** The filament's maker. */
  vendor?: string;
  /** The colours of a multi-colour filament in order, hex digits without `#`. */
  multiColourHexes?: string[];
  multiColourDirection?: 'coaxial' | 'longitudinal';
  /** The spool's comment. */
  comment?: string;
}

/** What the simulated Spoolman starts with. */
export interface SimSpoolman {
  spools: SimSpool[];
  /** The active spool's id, or null for none. */
  activeId: number | null;
}

/** A spool as Spoolman answers it; a spool with less than its initial weight has been used. */
function spoolmanSpool(spool: SimSpool): Record<string, unknown> {
  const used = Math.max(0, spool.initialG - spool.remainingG);
  return {
    id: spool.id,
    registered: spool.registered ?? '2026-10-01T08:00:00Z',
    first_used: used > 0 ? '2026-10-20T08:00:00Z' : null,
    remaining_weight: spool.remainingG,
    initial_weight: spool.initialG,
    used_weight: used,
    archived: spool.archived === true,
    ...(spool.comment === undefined ? {} : { comment: spool.comment }),
    filament: {
      id: spool.filamentId ?? 1,
      material: spool.material,
      color_hex: spool.colourHex,
      ...(spool.filamentName === undefined ? {} : { name: spool.filamentName }),
      ...(spool.vendor === undefined ? {} : { vendor: { id: 1, name: spool.vendor } }),
      ...(spool.multiColourHexes === undefined
        ? {}
        : {
            multi_color_hexes: spool.multiColourHexes.join(','),
            multi_color_direction: spool.multiColourDirection ?? 'coaxial',
          }),
    },
  };
}

/** When every simulated config file was last changed, in Unix seconds. */
const CONFIG_MODIFIED_S = 1_793_000_000;

/** What `machine.system_info` answers. */
const SYSTEM_INFO = {
  cpu_info: {
    cpu_count: 4,
    bits: '64bit',
    processor: 'aarch64',
    cpu_desc: '',
    serial_number: '',
    hardware_desc: '',
    model: 'Cat board 4 Rev 1.0',
    total_memory: 3_884_836,
    memory_units: 'kB',
  },
  sd_info: {},
  distribution: {
    name: 'Debian GNU/Linux 12 (bookworm)',
    id: 'debian',
    version: '12',
    version_parts: { major: '12', minor: '', build_number: '' },
    like: '',
    codename: 'bookworm',
  },
  available_services: ['klipper', 'moonraker'],
  instance_ids: { moonraker: 'moonraker', klipper: 'klipper' },
  service_state: {},
  virtualization: { virt_type: 'none', virt_identifier: 'none' },
  python: { version: [3, 11, 2, 'final', 0], version_string: '3.11.2' },
  network: {
    wlan0: {
      mac_address: '02:00:00:00:00:31',
      ip_addresses: [
        { family: 'ipv4', address: '192.0.2.31', is_link_local: false },
        { family: 'ipv6', address: '2001:db8::31', is_link_local: false },
        { family: 'ipv6', address: 'fe80::31', is_link_local: true },
      ],
    },
  },
  canbus: {},
};

/** What `machine.proc_stats` reports for the network, per interface. */
const NETWORK_STATS = {
  lo: { rx_bytes: 1000, tx_bytes: 1000, rx_packets: 10, tx_packets: 10, bandwidth: 0 },
  wlan0: {
    rx_bytes: 123_456,
    tx_bytes: 654_321,
    rx_packets: 99,
    tx_packets: 77,
    bandwidth: 2048.5,
  },
};

/**
 * The simulated camera: four 320x240 frames of a laser dot moving over a floor, made once with
 * ImageMagick (`convert -size 320x240 xc:'#2b2724' -fill '#e0402a' -draw 'circle …' camera-N.jpg`).
 */
const CAMERA_FRAMES = [0, 1, 2, 3].map((index) =>
  readFileSync(new URL(`../assets/camera-${index}.jpg`, import.meta.url)),
);

/** How often the MJPEG stream sends the next frame. */
const CAMERA_FRAME_MS = 250;

const CAMERA_BOUNDARY = 'catframe';

/** What Moonraker fills in for a webcam field the configuration leaves out. */
const WEBCAM_DEFAULTS = {
  location: 'printer',
  service: 'mjpegstreamer',
  enabled: true,
  icon: 'mdiWebcam',
  target_fps: 15,
  target_fps_idle: 5,
  stream_url: '',
  snapshot_url: '',
  flip_horizontal: false,
  flip_vertical: false,
  rotation: 0,
  aspect_ratio: '4:3',
  extra_data: {},
  source: 'config',
};

/** What `machine.proc_stats` reports for memory, in kB. */
const SYSTEM_MEMORY = { total: 3_884_836, available: 3_000_000, used: 884_836 };

/** Klipper's default `min_extrude_temp`, in °C. */
const MIN_EXTRUDE_C = 170;
/** The simulated printer's one filament sensor, a switch that pauses a print on a runout. */
const FILAMENT_SENSOR = 'filament_switch_sensor runout';

/** Klipper's raw config: section, then option, then its text. */
type RawConfig = Record<string, Record<string, string>>;

/** A probed mesh: rows of Z offsets in millimetres, one row per Y position. */
type MeshMatrix = number[][];

/** The probed area of the simulated bed, as `[x, y]` corners in millimetres. */
/** How far one full turn of a levelling screw moves the bed, in mm, by its metric size. */
const SCREW_TURN_MM: Record<string, number> = { M3: 0.5, M4: 0.7, M5: 0.8, M6: 1.0 };

const MESH_MIN = [20, 20];
const MESH_MAX = [220, 220];

/** A slightly bowled 5x5 mesh, like the `default` profile Klipper loads at startup. */
const DEFAULT_MESH: MeshMatrix = [
  [0.062, 0.031, 0.012, 0.027, 0.058],
  [0.038, 0.011, -0.006, 0.009, 0.033],
  [0.025, 0.003, -0.015, 0.001, 0.021],
  [0.041, 0.014, -0.002, 0.012, 0.036],
  [0.07, 0.039, 0.019, 0.034, 0.064],
];

/** Sub-steps Klipper's interpolation puts between two probed points (`mesh_pps`, bilinear here). */
const MESH_STEPS = 2;

/** What Klipper keeps with a saved profile: how the mesh was probed and interpolated. */
function meshParams(points: MeshMatrix, min: number[], max: number[]): Record<string, unknown> {
  return {
    min_x: min[0],
    max_x: max[0],
    min_y: min[1],
    max_y: max[1],
    x_count: points[0]?.length ?? 0,
    y_count: points.length,
    mesh_x_pps: MESH_STEPS,
    mesh_y_pps: MESH_STEPS,
    algo: 'lagrange',
    tension: 0.2,
  };
}

/** The interpolated `mesh_matrix` Klipper compensates with: `MESH_STEPS` points per probed gap. */
function interpolate(points: MeshMatrix): MeshMatrix {
  if (points.length < 2 || (points[0]?.length ?? 0) < 2) return structuredClone(points);
  const at = (y: number, x: number): number => points[y]?.[x] ?? 0;
  const rows: MeshMatrix = [];
  for (let y = 0; y <= (points.length - 1) * MESH_STEPS; y++) {
    const y0 = Math.min(Math.floor(y / MESH_STEPS), points.length - 2);
    const fy = y / MESH_STEPS - y0;
    const row: number[] = [];
    for (let x = 0; x <= ((points[0]?.length ?? 1) - 1) * MESH_STEPS; x++) {
      const x0 = Math.min(Math.floor(x / MESH_STEPS), (points[0]?.length ?? 2) - 2);
      const fx = x / MESH_STEPS - x0;
      const top = at(y0, x0) * (1 - fx) + at(y0, x0 + 1) * fx;
      const bottom = at(y0 + 1, x0) * (1 - fx) + at(y0 + 1, x0 + 1) * fx;
      row.push(Math.round((top * (1 - fy) + bottom * fy) * 1e6) / 1e6);
    }
    rows.push(row);
  }
  return rows;
}

function bedMeshState(
  points: MeshMatrix,
  profileName: string,
  profiles: Record<string, unknown>,
): Record<string, unknown> {
  return {
    profile_name: profileName,
    mesh_min: [...MESH_MIN],
    mesh_max: [...MESH_MAX],
    probed_matrix: structuredClone(points),
    mesh_matrix: interpolate(points),
    profiles,
  };
}

/** The motors a printer has unless `addMotion` gives it others. */
const DEFAULT_STEPPERS = ['stepper_x', 'stepper_y', 'stepper_z'];

/** The `stepper_enable` object with every stepper powered or none. */
function steppersEnabled(enabled: boolean, names = DEFAULT_STEPPERS): ObjectState[string] {
  return { steppers: Object.fromEntries([...names, 'extruder'].map((name) => [name, enabled])) };
}

function defaultObjects(): ObjectState {
  return {
    webhooks: { state: 'ready', state_message: 'Printer is ready' },
    print_stats: {
      state: 'standby',
      filename: '',
      print_duration: 0,
      total_duration: 0,
      filament_used: 0,
      message: '',
    },
    gcode_move: { extrude_factor: 1, homing_origin: [0, 0, 0, 0], absolute_coordinates: true },
    virtual_sdcard: { progress: 0, is_active: false, file_position: 0, file_size: 0 },
    display_status: { progress: 0, message: null },
    toolhead: {
      axis_minimum: [0, 0, 0, 0],
      axis_maximum: [220, 220, 250, 0],
      homed_axes: '',
      position: [0, 0, 0, 0],
    },
    stepper_enable: steppersEnabled(false),
    exclude_object: excludeObjectState(),
    heater_bed: { temperature: 22, target: 0, power: 0 },
    extruder: { temperature: 22, target: 0, power: 0 },
    'temperature_sensor mcu_temp': {
      temperature: 38,
      measured_min_temp: 30,
      measured_max_temp: 40,
    },
    'tmc2209 stepper_x': { drv_status: { cs_actual: 16, stst: 1 }, temperature: null },
    [FILAMENT_SENSOR]: { filament_detected: true, enabled: true },
    probe: { name: 'probe', last_query: false, last_z_result: 0 },
    bed_mesh: bedMeshState(DEFAULT_MESH, 'default', {
      default: {
        points: structuredClone(DEFAULT_MESH),
        mesh_params: meshParams(DEFAULT_MESH, MESH_MIN, MESH_MAX),
      },
    }),
    configfile: {
      config: {},
      save_config_pending: false,
      save_config_pending_items: {},
      settings: {
        heater_bed: { max_power: 1, max_temp: 110 },
        extruder: { max_power: 1, max_temp: 300 },
        'temperature_sensor mcu_temp': { sensor_type: 'temperature_mcu' },
        'tmc2209 stepper_x': { run_current: 0.8 },
        [FILAMENT_SENSOR]: { switch_pin: '^PG12', pause_on_runout: true },
        bed_mesh: { mesh_min: [...MESH_MIN], mesh_max: [...MESH_MAX], probe_count: [3, 3] },
      },
    },
  };
}

/** A macro variable's value: a number or Python's `None`, the only literals the sim takes. */
function literal(text: string | undefined): number | null {
  if (text === 'None') return null;
  const value = Number(text);
  if (!Number.isFinite(value)) throw new RpcError(400, `Unable to parse '${text}' as a literal`);
  return value;
}

function pick(state: ObjectState, request: Subscription): ObjectState {
  const result: ObjectState = {};
  for (const [name, fields] of Object.entries(request)) {
    const object = state[name];
    if (object === undefined) continue;
    result[name] =
      fields === null
        ? { ...object }
        : Object.fromEntries(fields.filter((f) => f in object).map((f) => [f, object[f]]));
  }
  return result;
}

/**
 * A fake Moonraker for tests and development: JSON-RPC over WebSocket with the read-only subset the
 * adapter uses, plus controls to change Klipper state and push status updates.
 */
export class MoonrakerSim {
  readonly received: Array<{ method: string; params: unknown }> = [];
  readonly userAgents: string[] = [];
  #objects: ObjectState = defaultObjects();
  #objectNames: string[] | null = null;
  #klippy: KlippyState = 'ready';
  #stateMessage = 'Printer is ready';
  #metadata = new Map<string, Record<string, unknown>>();
  #connections = new Set<Connection>();
  #eventtime = 0;
  #ignored = new Set<string>();
  #delays = new Map<string, number>();
  #frozen = false;
  #offline = false;
  #offlineAttempts = 0;
  #onSubscribe: ObjectState | null = null;
  #afterSubscribe: ObjectState | null = null;
  #lenientIdentify = false;
  /** What `server.temperature_store` answers; undefined builds it from the samples taken. */
  #temperatureStore: Record<string, Record<string, unknown[]>> | null | undefined;
  /** Samples taken by `sampleTemperatures`, oldest first; empty answers with the live state. */
  #samples: Record<string, Record<string, unknown[]>> = {};
  #disk = { total: 31_000_000_000, used: 6_200_000_000, free: 24_800_000_000 };
  #host: SimHost = { cpuTemp: 45.2, cpuUsage: 12.5, throttledBits: 0, bootedAtS: 1_793_070_000 };
  #configFiles = new Map<string, string>([['printer.cfg', '[printer]\nkinematics: corexy\n']]);
  #failingConfigFiles = new Set<string>();
  #stallingConfigFiles = new Set<string>();
  #log: { content: Buffer; ranges: boolean } | null = null;
  #grownConfigFiles = new Map<string, string>();
  /** Klipper's raw config from printer.cfg: the sections before and after the farm's include. */
  #klipperSections: { before: RawConfig; after: RawConfig } = {
    before: {
      printer: { kinematics: 'corexy' },
      [FILAMENT_SENSOR]: { switch_pin: '^PG12', pause_on_runout: 'True' },
    },
    after: {},
  };
  /** The farm's file as Klipper loaded it at its last start; null when it loaded none. */
  #loadedFarmText: string | null = null;
  /** The files of the `gcodes` root. */
  readonly files: SimFiles;
  /** Every HTTP request, as `METHOD /path`. */
  readonly httpRequests: string[] = [];
  /** The `Range` of each download of the log, in order. */
  readonly logRanges: string[] = [];
  #warnings: string[] = [];
  #webcams: Record<string, unknown>[] = [];
  /** Moonraker's database, `namespace` then `key`, as clients such as Fluidd write it. */
  readonly #database = new Map<string, unknown>();
  /** The mesh the next print start probes, or null for a start that probes nothing. */
  #meshOnPrintStart: MeshMatrix | null = null;
  /** The simulated Spoolman; null while the printer has none. */
  #spoolman: { spools: Map<number, SimSpool>; activeId: number | null } | null = null;
  #spoolmanDown = false;
  /** Whether the PAUSE macro turns the runout sensor off, as set by `setPauseMacroDisablesSensor`. */
  #pauseMacroDisablesSensor = false;
  /** Whether a pause sets the nozzle to 0 first, as set by `setPauseMacroHeaterOff`. */
  #pauseMacroHeaterOff = false;
  #lights: SimLightState | null = null;
  /** Messages that methods fail with, by method, as set by `fail`. */
  #failures = new Map<string, string>();
  /** The boards stay shut down through a restart of Klipper alone. */
  #boardsShutDown = false;
  #restart: { firmware: boolean; elapsedS: number } | null = null;
  /**
   * A long G-code command under way, such as `BED_MESH_CALIBRATE` from a start macro, with the
   * requests that wait behind it in Klipper's G-code queue; null when none.
   */
  #long: { name: string; waiting: Array<{ run(): void; drop(error: RpcError): void }> } | null =
    null;
  /** Moonraker's `gcode_store`: what every client sent and what Klipper said, the newest last. */
  readonly #gcodeStore: Array<{ message: string; time: number; type: 'command' | 'response' }> = [];
  /** Every line sent through `printer.gcode.script`, in order. */
  readonly sentScripts: string[] = [];
  /** The bed's height over each screw of `[screws_tilt_adjust]`, in mm, as the probe finds it. */
  #screwHeights: number[] = [];
  /** How long the probe takes over each screw. */
  #screwProbeMs = 800;
  /** Open MJPEG streams, so `stop` can end them. */
  #streams = new Set<ServerResponse>();
  #heaters = new SimHeaters();
  /** Every file `printer.print.start` was asked for, refused or not, in order. */
  readonly printStarts: string[] = [];
  /** The jobs started here, oldest first; the last one may still run. */
  #history: SimJob[] = [];
  #job: SimJob | null = null;
  /** The simulator's own time in Unix seconds. It never reads the system clock. */
  #clockS = CLOCK_START_S;
  /** False for a printer whose Moonraker has no `history` component. */
  #hasHistory = true;
  #nextPrintStartFails: 'refuse' | 'silent' | null = null;
  /** Whether Klipper has `[sdcard_loop]`; see `addLoops`. */
  #loops: boolean | 'deaf' = false;
  /** What `G28` answers with instead of homing; null homes. */
  #homingFailure: string | null = null;
  /** The motors of the printer's axes, by their section names. */
  #steppers: string[] = [...DEFAULT_STEPPERS];
  /** How far `FORCE_MOVE` turned each motor, in millimetres; Klipper itself never knows. */
  readonly forcedMm: Record<string, number> = {};
  /** Whether `G1` moves relative to where the toolhead is (`G91`) rather than to a position. */
  #relativeMoves = false;
  /** What the next `BED_MESH_CALIBRATE` probes; null probes the default bed. */
  #nextProbe: MeshMatrix | null = null;
  /** The message the next `BED_MESH_CALIBRATE` fails with; null measures. */
  #probeFailure: string | null = null;
  /** Numbers the adaptive meshes, which Klipper names `adaptive-<hex>`. */
  #adaptiveMeshes = 0xa1;
  /**
   * The sections of the `SAVE_CONFIG` block as Klipper's configfile holds them: those printer.cfg
   * had when Klipper started and those set since. `SAVE_CONFIG` writes them.
   */
  #autosave = new Set<string>(['bed_mesh default']);
  /**
   * What `save_config_pending_items` reports: per section the options set since Klipper started,
   * or null for a section marked for removal. Klipper never takes an item back by itself.
   */
  #pending: Record<string, Record<string, string> | null> = {};
  /** What printer.cfg holds, read again when Klipper restarts. */
  #saved: { autosave: Set<string>; profiles: Record<string, unknown> } = {
    autosave: new Set(this.#autosave),
    profiles: structuredClone(this.#objects.bed_mesh?.profiles as Record<string, unknown>),
  };
  /** The G-code states `SAVE_GCODE_STATE` saved, by name. */
  #savedGcodeStates = new Map<string, boolean>();
  /** Every line that ran a macro of the printer, with its parameters, in order. */
  readonly macroRuns: string[] = [];
  /**
   * What the stock `START_PRINT` of `addPrintPreparation` did at each print start, oldest first:
   * `full` homed, wiped the nozzle and measured the bed; `skipped` found `prepare` set by the
   * printer's own preparation and did none of it.
   */
  readonly startPrintPreparations: Array<'full' | 'skipped'> = [];
  /** When a delayed G-code of the loaded config runs `PRINT_PREPARE_CLEAR`, on the sim's clock. */
  #forgetPreparationAtS: number | null = null;
  /**
   * The config's `[delayed_gcode]` sections with an `initial_duration`, armed when Klipper came back
   * from a restart: when each runs on the sim's clock and its lines.
   */
  #startupGcode: Array<{ atS: number; lines: string[] }> = [];

  readonly #server: Server;
  readonly #wss: WebSocketServer;
  readonly #apiKey: string | null;

  private constructor(
    server: Server,
    wss: WebSocketServer,
    apiKey: string | null,
    files: SimFiles,
  ) {
    this.#server = server;
    this.#wss = wss;
    this.#apiKey = apiKey;
    this.files = files;
    files.configSink = (path, text) => this.#configFiles.set(path, text);
    this.#mergeRawConfig();
  }

  static async start(
    options: {
      apiKey?: string;
      port?: number;
      lenientIdentify?: boolean;
      /** Gives the printer a Spoolman: `server.info` lists the component and the spoolman methods answer. */
      spoolman?: SimSpoolman;
      /** Gives the printer lights; see `SimLights`. */
      lights?: SimLights;
      /** The `gcodes` root of another printer, for printers that share one folder. */
      files?: SimFiles;
      /** False leaves out the `history` component: `server.history.list` is then an unknown method. */
      history?: boolean;
    } = {},
  ): Promise<MoonrakerSim> {
    const server = createServer((req, res) => sim.#serveHttp(req, res));
    const wss = new WebSocketServer({ noServer: true });
    const sim = new MoonrakerSim(
      server,
      wss,
      options.apiKey ?? null,
      options.files ?? new SimFiles(),
    );
    sim.#lenientIdentify = options.lenientIdentify ?? false;
    sim.#hasHistory = options.history ?? true;
    if (options.spoolman !== undefined) {
      sim.#spoolman = {
        spools: new Map(options.spoolman.spools.map((spool) => [spool.id, { ...spool }])),
        activeId: options.spoolman.activeId,
      };
    }
    if (options.lights !== undefined) sim.#addLights(options.lights);
    server.on('connection', (socket) => {
      if (!sim.#offline) return;
      sim.#offlineAttempts += 1;
      socket.destroy();
    });
    server.on('upgrade', (req, socket, head) => {
      if (req.url !== '/websocket') {
        socket.destroy();
        return;
      }
      sim.userAgents.push(req.headers['user-agent'] ?? '');
      wss.handleUpgrade(req, socket, head, (ws) => sim.#accept(ws));
    });
    await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
    return sim;
  }

  /** Klipper's objects as they stand now, to read and never to change. */
  status(): Readonly<Record<string, Readonly<Record<string, unknown>>>> {
    return this.#objects;
  }

  get url(): string {
    const { port } = this.#server.address() as AddressInfo;
    return `http://127.0.0.1:${port}`;
  }

  setKlippy(state: KlippyState, message?: string): void {
    this.#klippy = state;
    if (state === 'shutdown') this.#boardsShutDown = true;
    if (state === 'ready') this.#boardsShutDown = false;
    this.#stateMessage = message ?? (state === 'ready' ? 'Printer is ready' : `Klipper ${state}`);
    this.#objects.webhooks = { state, state_message: this.#stateMessage };
    if (state === 'disconnected') {
      const long = this.#long;
      this.#long = null;
      for (const request of long?.waiting ?? []) {
        request.drop(new RpcError(503, 'Klippy Disconnected'));
      }
      for (const connection of this.#connections) connection.subscription = null;
      this.#broadcast('notify_klippy_disconnected', []);
    } else if (state === 'shutdown') {
      this.#broadcast('notify_klippy_shutdown', []);
      // Subscribers to `webhooks` also get the new state with Klipper's reason, as from Moonraker.
      this.setStatus({ webhooks: { state, state_message: this.#stateMessage } });
    } else if (state === 'ready') {
      this.#broadcast('notify_klippy_ready', []);
    }
  }

  setStatus(patch: ObjectState): void {
    const startsPrint =
      patch.print_stats?.state === 'printing' && this.#objects.print_stats?.state !== 'printing';
    this.#applyStatus(patch);
    this.#watchRunout();
    // The start macro meshes the bed while the print starts; the update follows the state change.
    if (startsPrint && this.#meshOnPrintStart !== null && this.#objects.bed_mesh !== undefined) {
      const mesh = this.#meshOnPrintStart;
      this.#meshOnPrintStart = null;
      // Klipper saves a fresh mesh into a profile at once (`default` unless the macro names one) and
      // makes it the active one, all in the same update as the new matrix.
      const profiles = {
        ...(this.#bedMesh().profiles as Record<string, unknown>),
        default: {
          points: structuredClone(mesh),
          mesh_params: meshParams(mesh, MESH_MIN, MESH_MAX),
        },
      };
      this.#updateBedMesh({
        profile_name: 'default',
        probed_matrix: mesh,
        mesh_matrix: interpolate(mesh),
        profiles,
      });
    }
  }

  /** Moves every heater towards its target and a running job towards its end. */
  tick(seconds: number): void {
    this.#clockS += seconds;
    this.#advanceHeaters(seconds);
    this.#advanceJob(seconds);
    this.#advanceRestart(seconds);
    this.#runStartupGcode();
    if (this.#forgetPreparationAtS !== null && this.#clockS >= this.#forgetPreparationAtS) {
      this.#forgetPreparationAtS = null;
      if (this.#objects[START_PRINT] !== undefined) {
        this.#applyStatus({ [START_PRINT]: { prepare: 0 } });
      }
    }
  }

  /**
   * The heaters reach their targets now, while the clock and a running job stand still. A test that
   * waits for a print to start uses this and not `tick`: a bed still warm from the print before lets
   * the next one start at once, and a long tick would then run it to its end.
   */
  heatUp(): void {
    this.#advanceHeaters(HEAT_UP_S);
  }

  #advanceHeaters(seconds: number): void {
    const patch: ObjectState = {};
    for (const [name, object] of Object.entries(this.#objects)) {
      if (!NOZZLE.test(name) && name !== 'heater_bed' && !name.startsWith('heater_generic ')) {
        continue;
      }
      const status = object as unknown as HeaterStatus;
      const next = this.#heaters.advance(heaterId(name), status, seconds);
      if (next.temperature !== status.temperature || next.power !== status.power) {
        patch[name] = { ...next };
      }
    }
    if (Object.keys(patch).length > 0) this.#applyStatus(patch);
  }

  /** How fast one heater moves, in °C a second; `heater` as Klipper's `HEATER=` names it. */
  setHeatRate(heater: string, cPerS: number): void {
    this.#heaters.setRate(heater, cPerS);
  }

  /** Ends the running job, as the printer would. */
  finishPrint(state: 'complete' | 'cancelled' | 'error'): void {
    const job = this.#job;
    if (job !== null) this.#endJob(job, HISTORY_STATUS[state]);
    this.#job = null;
    this.files.inUse = null;
    this.setStatus({ print_stats: { state }, virtual_sdcard: { is_active: false } });
    // A print's end G-code switches its heaters off.
    this.#runLine('TURN_OFF_HEATERS');
  }

  /**
   * The running job stops with an error, as a failed probe in a start macro stops it. No end G-code
   * runs, so its heaters stay on, as on a Klipper whose `on_error_gcode` leaves them.
   */
  failPrint(message: string): void {
    const job = this.#job;
    if (job !== null) this.#endJob(job, HISTORY_STATUS.error);
    this.#job = null;
    this.files.inUse = null;
    this.setStatus({
      print_stats: { state: 'error', message },
      virtual_sdcard: { is_active: false },
    });
  }

  /**
   * The next `printer.print.start` fails: `refuse` answers with an error, `silent` never answers and
   * starts nothing, so the client times out and does not know what happened.
   */
  failNextPrintStart(kind: 'refuse' | 'silent'): void {
    this.#nextPrintStartFails = kind;
  }

  /** Every `G28` from now on fails with Klipper's `message`, as a homing with a loose endstop does. */
  failHoming(message: string): void {
    this.#homingFailure = message;
  }

  #endJob(job: SimJob, status: SimJobStatus): void {
    job.status = status;
    job.endedS = this.#clockS;
  }

  /** Sets the simulator's clock, which stamps the jobs it runs; `tick` moves it on from there. */
  setTime(at: Date): void {
    this.#clockS = at.getTime() / 1000;
  }

  /**
   * Puts a finished or abandoned job into the history without running it, such as one that ended
   * `interrupted` or `klippy_shutdown` while the manager was away. It gets the next job id.
   */
  addHistoryJob(job: SimHistoryJob): void {
    this.#history.push({
      id: this.#nextJobId(),
      filename: job.filename,
      status: job.status,
      startedS: job.startedAt.getTime() / 1000,
      endedS: job.endedAt === null ? null : job.endedAt.getTime() / 1000,
      printedS: job.printedS ?? 0,
      lengthS: 0,
      filamentMm: job.filamentMm ?? 0,
      spoolIds: job.spoolIds ?? null,
      pauses: [],
      loops: null,
    });
  }

  #nextJobId(): string {
    return (this.#history.length + 1).toString(16).padStart(6, '0');
  }

  #advanceJob(seconds: number): void {
    const job = this.#job;
    if (job === null || this.#objects.print_stats?.state !== 'printing') return;
    job.printedS += seconds;
    if (job.loops !== null) job.loops.placeS += seconds;
    if (job.loops !== null && !this.#passLoops(job, job.loops)) return;
    const stop = job.pauses[0];
    const placeS = job.loops?.placeS ?? job.printedS;
    if (stop !== undefined && placeS >= stop.time * job.lengthS) {
      job.pauses.shift();
      const overS = placeS - stop.time * job.lengthS;
      job.printedS -= overS;
      if (job.loops !== null) job.loops.placeS -= overS;
      this.#applyStatus({
        print_stats: { print_duration: job.printedS, filament_used: this.#filamentUsed(job) },
        virtual_sdcard: { progress: stop.file },
      });
      this.setStatus(this.#pausing());
      return;
    }
    if (placeS >= job.lengthS) {
      if (job.loops !== null) {
        this.#applyStatus({ print_stats: { filament_used: this.#filamentUsed(job) } });
      }
      this.finishPrint('complete');
      return;
    }
    this.#applyStatus({
      print_stats: { print_duration: job.printedS, filament_used: this.#filamentUsed(job) },
      virtual_sdcard: { progress: placeS / job.lengthS },
    });
    this.#watchRunout();
  }

  /**
   * Takes a job through the loop lines it passed since the last tick, back to where a loop with
   * passes left begins. False when a line of the file ended the job with an error.
   */
  #passLoops(job: SimJob, loops: SimLoops): boolean {
    for (;;) {
      const mark = loops.marks[loops.next];
      const markS = (mark?.share ?? Number.POSITIVE_INFINITY) * job.lengthS;
      const stopS = (job.pauses[0]?.time ?? Number.POSITIVE_INFINITY) * job.lengthS;
      if (mark === undefined || markS > loops.placeS || stopS < markS) return true;
      loops.next += 1;
      if (mark.kind === 'desist') {
        const message = 'Only permitted outside of a SD file.';
        this.emitConsole(`!! ${message}`);
        this.failPrint(message);
        return false;
      }
      if (mark.kind === 'begin') {
        const left = mark.count === 0 ? Number.POSITIVE_INFINITY : mark.count;
        loops.open.push({ next: loops.next, share: mark.share, left });
        continue;
      }
      const loop = loops.open.at(-1);
      if (loop === undefined) continue;
      loop.left -= 1;
      if (loop.left <= 0) {
        loops.open.pop();
        continue;
      }
      if (loops.plate?.from === loop.share) loops.plate.done += 1;
      loops.next = loop.next;
      loops.placeS -= markS - loop.share * job.lengthS;
      job.pauses = pauseStops(this.files.get(job.filename)).filter(({ file }) => file > loop.share);
    }
  }

  /**
   * The file's filament extruded so far: its `filament_total` (else 2 mm a second of its length)
   * spread evenly over the job, or over each pass of its plate, as `print_stats.filament_used`
   * counts it.
   */
  #filamentUsed(job: SimJob): number {
    const total = this.#metadata.get(job.filename)?.filament_total;
    const totalMm = typeof total === 'number' ? total : job.lengthS * 2;
    if (job.lengthS <= 0) return 0;
    const plate = job.loops?.plate ?? null;
    if (job.loops !== null && plate !== null) {
      const share = (job.loops.placeS / job.lengthS - plate.from) / (plate.to - plate.from);
      return Math.round(totalMm * (plate.done + Math.min(1, Math.max(0, share))) * 10) / 10;
    }
    return Math.round((totalMm * job.printedS * 10) / job.lengthS) / 10;
  }

  /** Klipper leaves, and whatever the printer was doing goes with it; `tick` brings it back. */
  #beginRestart(firmware: boolean): void {
    this.setKlippy('disconnected');
    if (this.#job !== null) this.finishPrint('error');
    this.setStatus({ print_stats: { state: 'standby', filename: '' } });
    // A restarted Klipper knows no target and no position: heaters and motors start switched off.
    this.setStatus({
      toolhead: { homed_axes: '' },
      ...(this.#objects.stepper_enable === undefined
        ? {}
        : { stepper_enable: steppersEnabled(false) }),
    });
    for (const [name, object] of Object.entries(this.#objects)) {
      if (object.target !== undefined) this.setStatus({ [name]: { target: 0, power: 0 } });
    }
    // Klipper keeps the last screw measurement only until it restarts.
    if (this.#objects.screws_tilt_adjust !== undefined) {
      this.setStatus({ screws_tilt_adjust: { results: {} } });
    }
    this.#restart = { firmware, elapsedS: 0 };
    this.#startupGcode = [];
    // Klipper reads printer.cfg again: what it held for SAVE_CONFIG is gone.
    const saved = this.#saved;
    this.#autosave = new Set(saved.autosave);
    if (this.#objects.bed_mesh !== undefined) {
      this.#updateBedMesh({ profiles: structuredClone(saved.profiles) });
    }
    this.#setPending({}, false);
  }

  /**
   * Sets options of a section for `SAVE_CONFIG`, as `ConfigAutoSave.set` in Klipper's
   * `klippy/configfile.py` does: the section joins the block and the options its pending item.
   */
  #configSet(section: string, options: Record<string, string>): void {
    this.#autosave.add(section);
    this.#setPending(
      { ...this.#pending, [section]: { ...this.#pending[section], ...options } },
      true,
    );
  }

  /**
   * Removes a section, as `ConfigAutoSave.remove_section` in `klippy/configfile.py` does. A section
   * of the block, even one set since Klipper started, stays pending as null, for `SAVE_CONFIG` to
   * drop; one only pending is forgotten; anything else changes nothing. The flag never clears.
   */
  #configRemove(section: string): void {
    if (this.#autosave.delete(section)) {
      this.#setPending({ ...this.#pending, [section]: null }, true);
    } else if (this.#pending[section] != null) {
      const { [section]: _, ...rest } = this.#pending;
      this.#setPending(rest, true);
    }
  }

  #setPending(items: Record<string, Record<string, string> | null>, pending: boolean): void {
    this.#pending = items;
    this.#applyStatus({
      configfile: {
        save_config_pending: pending,
        save_config_pending_items: structuredClone(items),
      },
    });
  }

  /** Restarts Klipper as `RESTART` does; `tick` brings it back, with the config files read again. */
  restartKlipper(): void {
    this.#beginRestart(false);
  }

  /** The times are a real printer's, which is back about seven seconds after a firmware restart. */
  #advanceRestart(seconds: number): void {
    const restart = this.#restart;
    if (restart === null) return;
    restart.elapsedS += seconds;
    if (restart.elapsedS < RESTART_STARTUP_S) return;
    if (restart.elapsedS < RESTART_READY_S) {
      if (this.#klippy !== 'startup') this.setKlippy('startup');
      return;
    }
    this.#restart = null;
    if (this.#boardsShutDown && !restart.firmware) {
      this.setKlippy('error', BOARDS_SHUT_DOWN);
      return;
    }
    this.#loadFarmConfig();
    this.setKlippy('ready');
    this.#armStartupGcode();
  }

  /**
   * Arms every `[delayed_gcode]` of the loaded config that has an `initial_duration`, as Klipper does
   * once it is ready: it runs that many seconds later. One without it waits for
   * `UPDATE_DELAYED_GCODE` and is not armed.
   */
  #armStartupGcode(): void {
    const config = (this.#objects.configfile as { config: RawConfig }).config;
    this.#startupGcode = Object.entries(config)
      .filter(
        ([name, options]) =>
          name.startsWith('delayed_gcode ') && Number(options.initial_duration ?? 0) > 0,
      )
      .map(([, options]) => ({
        atS: this.#clockS + Number(options.initial_duration),
        lines: (options.gcode ?? '').split('\n').filter((line) => line.trim() !== ''),
      }));
  }

  /** Runs the startup delayed G-codes whose time has come, in the order of their times. */
  #runStartupGcode(): void {
    const due = this.#startupGcode
      .filter((timer) => timer.atS <= this.#clockS)
      .sort((a, b) => a.atS - b.atS);
    if (due.length === 0) return;
    this.#startupGcode = this.#startupGcode.filter((timer) => timer.atS > this.#clockS);
    for (const timer of due) for (const line of timer.lines) this.#runLine(line);
  }

  /**
   * Loads the farm's `plastic-barrel.cfg` as Klipper does at a restart when `printer.cfg` includes
   * it: its version stamp, its runout macro and, where it has one, the override that makes the runout
   * sensor run that macro instead of pausing (F213). Without the include all of it goes again.
   */
  #loadFarmConfig(): void {
    const settings = (this.#objects.configfile as { settings: Record<string, unknown> }).settings;
    const text = this.#configFiles.get('plastic-barrel.cfg') ?? null;
    const included = /^\[include plastic-barrel\.cfg\]\s*$/m.test(
      this.#configFiles.get('printer.cfg') ?? '',
    );
    const names = ['gcode_macro _PB_CONFIG', 'gcode_macro _PB_RUNOUT'];
    this.#loadedFarmText = included ? text : null;
    this.#mergeRawConfig();
    if (!included || text === null) {
      for (const name of names) delete this.#objects[name];
      if (this.#objectNames !== null) {
        this.#objectNames = this.#objectNames.filter((name) => !names.includes(name));
      }
      settings[FILAMENT_SENSOR] = { switch_pin: '^PG12', pause_on_runout: true };
      return;
    }
    const version = /variable_version: "([0-9a-f]+)"/.exec(text)?.[1] ?? '';
    const extra = Number(/variable_extra_mm: (\d+)/.exec(text)?.[1] ?? 0);
    this.#objects['gcode_macro _PB_CONFIG'] = { version };
    this.#objects['gcode_macro _PB_RUNOUT'] = { extra_mm: extra, start_mm: -1 };
    if (this.#objectNames !== null) {
      for (const name of names) if (!this.#objectNames.includes(name)) this.#objectNames.push(name);
    }
    settings[FILAMENT_SENSOR] = text.includes(`[${FILAMENT_SENSOR}]`)
      ? { switch_pin: '^PG12', pause_on_runout: false, runout_gcode: '_PB_RUNOUT' }
      : { switch_pin: '^PG12', pause_on_runout: true };
  }

  /**
   * Klipper's merged raw config (`configfile.config`): printer.cfg's sections before the include,
   * the farm's file as loaded, then the sections after it; a later option wins, as in Klipper.
   */
  #mergeRawConfig(): void {
    const merged: RawConfig = {};
    const add = (sections: RawConfig) => {
      for (const [name, options] of Object.entries(sections)) {
        merged[name] = { ...merged[name], ...options };
      }
    };
    add(this.#klipperSections.before);
    const parsed =
      this.#loadedFarmText === null
        ? null
        : parseKlipperConfig(this.#loadedFarmText, { farmMacros: true });
    if (parsed?.ok) {
      for (const section of parsed.sections) {
        add({ [section.name]: Object.fromEntries(section.options.map((o) => [o.name, o.value])) });
      }
    }
    add(this.#klipperSections.after);
    const configfile = this.#objects.configfile as {
      config: RawConfig;
      settings: Record<string, unknown>;
    };
    configfile.config = merged;
    // The parsed form of the delayed G-codes: Klipper reports their delays as numbers.
    for (const name of Object.keys(configfile.settings)) {
      if (name.startsWith('delayed_gcode ')) delete configfile.settings[name];
    }
    for (const [name, options] of Object.entries(merged)) {
      if (!name.startsWith('delayed_gcode ')) continue;
      configfile.settings[name.toLowerCase()] = {
        initial_duration: Number(options.initial_duration ?? 0),
        gcode: options.gcode ?? '',
      };
    }
  }

  /**
   * Sets the sections of printer.cfg and its other includes, before and after the farm's include,
   * as Klipper would report them after a restart: a K1C with Helper Script has
   * `temperature_fan soc_fan`, and a stock section after the include overrides the farm's values.
   */
  setKlipperSections(before: RawConfig, after: RawConfig = {}): void {
    this.#klipperSections = { before, after };
    this.#mergeRawConfig();
  }

  /** The runout sensor runs the farm's runout macro instead of pausing (F213). */
  #runoutRunsMacro(): boolean {
    const settings = (this.#objects.configfile as { settings: Record<string, unknown> }).settings;
    const sensor = settings[FILAMENT_SENSOR] as { runout_gcode?: string } | undefined;
    return sensor?.runout_gcode === '_PB_RUNOUT';
  }

  /** The filament the print used so far as real filament, as the farm's runout macro counts it. */
  #realFilamentUsed(): number {
    const used = Number(this.#objects.print_stats?.filament_used ?? 0);
    const factor = Number(this.#objects.gcode_move?.extrude_factor ?? 1);
    return used * factor;
  }

  /** The farm's runout watcher: pauses once the print used the macro's length since the runout. */
  #watchRunout(): void {
    const macro = this.#objects['gcode_macro _PB_RUNOUT'] as
      | { extra_mm?: number; start_mm?: number }
      | undefined;
    const start = macro?.start_mm ?? -1;
    if (macro === undefined || start < 0) return;
    const state = this.#objects.print_stats?.state;
    if (state === 'paused') return;
    if (state !== 'printing') {
      this.#applyStatus({ 'gcode_macro _PB_RUNOUT': { start_mm: -1 } });
      return;
    }
    if (this.#realFilamentUsed() - start < (macro.extra_mm ?? 0)) return;
    this.#applyStatus({ 'gcode_macro _PB_RUNOUT': { start_mm: -1 } });
    this.setStatus(this.#pausing());
  }

  /** Starts a job as `printer.print.start` does, or as a person at the printer's screen does. */
  startPrint(filename: string): void {
    if (this.#klippy !== 'ready') throw new RpcError(503, 'Klippy Disconnected');
    if (this.#nextPrintStartFails === 'refuse') {
      this.#nextPrintStartFails = null;
      throw new RpcError(400, 'Internal Error on the printer');
    }
    if (this.files.get(filename) === null) throw new RpcError(400, 'File not found');
    const state = this.#objects.print_stats?.state;
    if (state === 'printing' || state === 'paused') throw new RpcError(400, 'Printer is busy');
    const estimated = this.#metadata.get(filename)?.estimated_time;
    this.#job = {
      id: this.#nextJobId(),
      filename,
      status: 'in_progress',
      startedS: this.#clockS,
      endedS: null,
      printedS: 0,
      lengthS: typeof estimated === 'number' ? estimated : DEFAULT_JOB_LENGTH_S,
      filamentMm: null,
      // As Moonraker's Spoolman component: the spool active at the start, and each one set after.
      spoolIds:
        this.#spoolman === null
          ? null
          : this.#spoolman.activeId === null
            ? []
            : [this.#spoolman.activeId],
      pauses: pauseStops(this.files.get(filename)),
      loops: this.#loops !== false ? loopsOf(loopMarks(this.files.get(filename))) : null,
    };
    this.#history.push(this.#job);
    this.files.inUse = filename;
    // Klipper forgets the last print's objects when the next one starts, and learns this file's.
    if (this.#objects.exclude_object !== undefined) {
      this.#applyStatus({
        exclude_object: excludeObjectState(definedObjects(this.files.get(filename))),
      });
    }
    this.setStatus({
      print_stats: {
        state: 'printing',
        filename,
        print_duration: 0,
        filament_used: 0,
        message: '',
      },
      virtual_sdcard: { progress: 0, is_active: true },
    });
    const startPrint = this.#objects[START_PRINT] as { prepare?: number } | undefined;
    if (startPrint?.prepare !== undefined) {
      this.startPrintPreparations.push(startPrint.prepare === 0 ? 'full' : 'skipped');
      this.#applyStatus({ [START_PRINT]: { prepare: 0 } });
    }
  }

  /**
   * Gives the printer Klipper's `[sdcard_loop]` and the `M808` macro of its sample macros, so a file
   * may print its plate again and again. Without it such a file prints one pass.
   */
  addLoops(): void {
    this.#loops = true;
    this.addMacros({ M808: {} });
  }

  /** The printer takes `SDCARD_LOOP_DESIST` from now on and goes on repeating all the same. */
  ignoreLoopStop(): void {
    this.#loops = 'deaf';
  }

  /**
   * Gives the printer the stock macros of a Creality K1-series printer that prepare a print from
   * its screen (F139): `START_PRINT` with its `prepare` variable, `PRINT_PREPARED` and
   * `PRINT_PREPARE_CLEAR`, in Klipper's objects and its raw config. `START_PRINT` runs at every
   * print start: it homes, wipes the nozzle and measures the bed unless `prepare` is 1, and sets
   * `prepare` to 0 either way (`startPrintPreparations`).
   */
  addPrintPreparation(): void {
    this.addMacros({ START_PRINT: {}, PRINT_PREPARED: {}, PRINT_PREPARE_CLEAR: {} });
    this.#objects[START_PRINT] = { prepare: 0 };
    this.#klipperSections.before = {
      ...this.#klipperSections.before,
      [START_PRINT]: {
        variable_prepare: K1_PREPARATION_MACROS.startPrintPrepare,
        gcode: '\nG28',
      },
      'gcode_macro PRINT_PREPARED': { gcode: `\n${K1_PREPARATION_MACROS.printPrepared}` },
      'gcode_macro PRINT_PREPARE_CLEAR': { gcode: `\n${K1_PREPARATION_MACROS.printPrepareClear}` },
    };
    this.#mergeRawConfig();
  }

  /** Whether the `prepare` variable of the stock `START_PRINT` of `addPrintPreparation` is set. */
  get prepared(): boolean {
    const startPrint = this.#objects[START_PRINT] as { prepare?: number } | undefined;
    return (startPrint?.prepare ?? 0) !== 0;
  }

  /**
   * The printer prepares a print by itself, as when a file starts on its screen: it heats the bed
   * to 50 °C and the nozzle to 150 °C, its `PRINT_PREPARED` sets `prepare` to 1 and writes
   * "print prepared". Where the loaded config's `PRINT_PREPARED` also starts a delayed G-code that
   * runs `PRINT_PREPARE_CLEAR`, `prepare` goes back to 0 once `tick` passes its duration.
   */
  prepareAtScreen(): void {
    this.setStatus({
      heater_bed: { target: 50 },
      extruder: { target: 150 },
      [START_PRINT]: { prepare: 1 },
    });
    this.emitConsole('// print prepared');
    const config = (this.#objects.configfile as { config: RawConfig }).config;
    const timer = /UPDATE_DELAYED_GCODE ID=(\w+) DURATION=(\d+)/.exec(
      config['gcode_macro PRINT_PREPARED']?.gcode ?? '',
    );
    const delayed = timer === null ? undefined : config[`delayed_gcode ${timer[1]}`]?.gcode;
    if (timer !== null && delayed?.includes('PRINT_PREPARE_CLEAR')) {
      this.#forgetPreparationAtS = this.#clockS + Number(timer[2]);
    }
  }

  /** A running job pauses, as `PAUSE` does. */
  pausePrint(): void {
    if (this.#job === null || this.#objects.print_stats?.state !== 'printing') {
      throw new RpcError(400, 'Print is not printing');
    }
    this.setStatus(this.#pausing());
    if (this.#pauseMacroDisablesSensor) this.setFilamentSensorEnabled(false);
  }

  /**
   * Gives the printer `gcode_macro`s with the `description` Klipper reports for each; running one
   * records the line in `macroRuns`. A macro takes any parameters.
   */
  addMacros(macros: Record<string, { description?: string }>): void {
    const settings = (this.#objects.configfile as { settings: Record<string, unknown> }).settings;
    for (const [name, macro] of Object.entries(macros)) {
      this.#objects[`gcode_macro ${name}`] = {};
      settings[`gcode_macro ${name.toLowerCase()}`] = {
        gcode: '',
        ...(macro.description === undefined ? {} : { description: macro.description }),
      };
      if (this.#objectNames !== null) this.#objectNames.push(`gcode_macro ${name}`);
    }
  }

  /**
   * Gives the printer `T<n>` macros that keep a spool each, as Fluidd and Mainsail expect them:
   * `spoolId` is the macro's `spool_id` (left out, the macro has no such variable) and `savedId` the
   * value `[save_variables]` holds for the tool. Without any `savedId` it has no `[save_variables]`.
   */
  giveTools(tools: Array<{ spoolId?: number | null; savedId?: number | null }>): void {
    this.addMacros(Object.fromEntries(tools.map((_, tool) => [`T${tool}`, {}])));
    const patch: ObjectState = {};
    for (const [tool, { spoolId }] of tools.entries()) {
      if (spoolId !== undefined) patch[`gcode_macro T${tool}`] = { spool_id: spoolId };
    }
    if (tools.some(({ savedId }) => savedId !== undefined)) {
      this.#objectNames?.push('save_variables');
      patch.save_variables = {
        variables: Object.fromEntries(
          tools.flatMap(({ savedId }, tool) =>
            savedId === undefined ? [] : [[`t${tool}__spool_id`, savedId]],
          ),
        ),
      };
    }
    this.#applyStatus(patch);
  }

  /** Gives the printer a second nozzle, `extruder1`, cold and off, with the limits of the first. */
  addSecondNozzle(): void {
    const settings = (this.#objects.configfile as { settings: Record<string, unknown> }).settings;
    settings.extruder1 = { max_power: 1, max_temp: 300 };
    this.#objects.extruder1 = { temperature: 22, target: 0, power: 0 };
    this.#applyStatus({ toolhead: { extruder: 'extruder' } });
  }

  /** The spool a `T<n>` macro keeps and the one saved for the tool; null for none. */
  toolSpool(tool: number): { macro: number | null; saved: number | null } {
    const macro = this.#objects[`gcode_macro T${tool}`] as { spool_id?: number | null } | undefined;
    const saved = (
      this.#objects.save_variables as { variables?: Record<string, number | null> } | undefined
    )?.variables;
    return { macro: macro?.spool_id ?? null, saved: saved?.[`t${tool}__spool_id`] ?? null };
  }

  /**
   * Gives the printer fans a person may set: the part cooling fan (`[fan]`, by `M106` and `M107`)
   * and `[fan_generic NAME]`s (by `SET_FAN_SPEED`), all still at the start; `auto` adds fans Klipper
   * runs by itself by their full object names (`heater_fan hotend`).
   */
  addFans(fans: { part?: boolean; generic?: string[]; auto?: string[] }): void {
    const settings = (this.#objects.configfile as { settings: Record<string, unknown> }).settings;
    const names = [
      ...(fans.part === true ? ['fan'] : []),
      ...(fans.generic ?? []).map((name) => `fan_generic ${name}`),
      ...(fans.auto ?? []),
    ];
    for (const name of names) {
      this.#objects[name] = { speed: 0, rpm: null };
      settings[name] = { pin: 'PA8' };
      if (this.#objectNames !== null) this.#objectNames.push(name);
    }
  }

  /** Gives the printer a gantry it levels by `Z_TILT_ADJUST` (`z_tilt`) or `QUAD_GANTRY_LEVEL`. */
  addLevelling(kind: 'z_tilt' | 'quad_gantry_level'): void {
    this.#objects[kind] = { applied: false };
    const settings = (this.#objects.configfile as { settings: Record<string, unknown> }).settings;
    settings[kind] = {};
    if (this.#objectNames !== null) this.#objectNames.push(kind);
  }

  /**
   * Gives the printer's settings its `[printer] kinematics` and a section per motor (`stepper_x`,
   * `stepper_z1`), and with `forceMove` the `FORCE_MOVE` command. `dualCarriage` puts a second
   * head on the X axis. `forceMove: 'off'` keeps the section with the command switched off.
   */
  addMotion(motion: {
    kinematics: string;
    steppers?: string[];
    dualCarriage?: boolean;
    forceMove?: boolean | 'off';
  }): void {
    const settings = (this.#objects.configfile as { settings: Record<string, unknown> }).settings;
    this.#steppers = [...(motion.steppers ?? DEFAULT_STEPPERS)];
    settings.printer = { kinematics: motion.kinematics };
    for (const name of this.#steppers) settings[name] = { rotation_distance: 40 };
    if (motion.dualCarriage === true) settings.dual_carriage = { axis: 'x' };
    if (motion.forceMove !== undefined && motion.forceMove !== false) {
      settings.force_move = { enable_force_move: motion.forceMove === true };
    }
    this.#objects.stepper_enable = steppersEnabled(false, this.#steppers);
  }

  /**
   * Gives the printer `[screws_tilt_adjust]` on `CW-M3` threads. Without `screws` it has four near
   * the corners of its bed, named as people name them: front left (the base), front right, back
   * right, back left, with two of them off. `screws` places others, by the nozzle's X and Y, all
   * level.
   */
  addScrewsTilt(screws?: Array<[number, number]>): void {
    const settings = (this.#objects.configfile as { settings: Record<string, unknown> }).settings;
    const corners: Array<[number, number, string]> = [
      [30, 30, 'front left screw'],
      [190, 30, 'front right screw'],
      [190, 190, 'rear right screw'],
      [30, 190, 'rear left screw'],
    ];
    const placed =
      screws?.map(([x, y]): [number, number, string | null] => [x, y, null]) ?? corners;
    settings.screws_tilt_adjust = {
      ...Object.fromEntries(
        placed.flatMap(([x, y, name], index) => [
          [`screw${index + 1}`, [x, y]],
          ...(name === null ? [] : [[`screw${index + 1}_name`, name]]),
        ]),
      ),
      screw_thread: 'CW-M3',
      speed: 50,
      horizontal_move_z: 5,
    };
    this.#objects.screws_tilt_adjust = { error: false, max_deviation: null, results: {} };
    this.#screwHeights = screws === undefined ? [2.36, 2.43, 2.29, 2.37] : screws.map(() => 2.36);
    if (this.#objectNames !== null) this.#objectNames.push('screws_tilt_adjust');
  }

  /** The heights the probe finds over the screws next time, in the order of the section. */
  setScrewHeights(heights: number[]): void {
    this.#screwHeights = [...heights];
  }

  /** How long the probe takes over each screw; tests make it short. */
  setScrewProbeMs(ms: number): void {
    this.#screwProbeMs = ms;
  }

  /** The toolhead's position and the Z offset of the G-code, as the printer holds them. */
  get toolhead(): { position: number[]; zOffset: number; homedAxes: string } {
    const toolhead = this.#objects.toolhead as { position: number[]; homed_axes: string };
    const origin = this.#objects.gcode_move?.homing_origin as number[] | undefined;
    return {
      position: [...toolhead.position],
      zOffset: origin?.[2] ?? 0,
      homedAxes: toolhead.homed_axes,
    };
  }

  /** Klipper holds a change to its configuration that `SAVE_CONFIG` would write, as after a calibration. */
  setSavePending(pending: boolean): void {
    if (pending) this.#configSet('probe', { z_offset: '1.950' });
    else this.#setPending({}, false);
  }

  /** A paused job goes on, as Resume on the printer's screen does. */
  resumePrint(): void {
    if (this.#job === null || this.#objects.print_stats?.state !== 'paused') {
      throw new RpcError(400, 'Print is not paused');
    }
    this.setStatus({ print_stats: { state: 'printing' } });
  }

  /** `SET_HEATER_TEMPERATURE`, refused as Klipper refuses it. */
  #setHeater(heater: string, target: number): void {
    const name =
      heater === 'heater_bed' || NOZZLE.test(heater) ? heater : `heater_generic ${heater}`;
    if (this.#objects[name] === undefined) {
      throw new RpcError(400, `Unknown heater '${heater}'`);
    }
    const settings = this.#objects.configfile?.settings as Record<string, { max_temp?: number }>;
    const maxTemp = settings[name]?.max_temp ?? DEFAULT_MAX_TEMP_C;
    if (target !== 0 && target > maxTemp) {
      throw new RpcError(400, `Requested temperature (${target}) out of range (0:${maxTemp})`);
    }
    this.#applyStatus({ [name]: { target } });
  }

  #applyStatus(patch: ObjectState): void {
    for (const [name, fields] of Object.entries(patch)) {
      this.#objects[name] = { ...(this.#objects[name] ?? {}), ...fields };
    }
    this.#eventtime += 0.25;
    for (const connection of this.#connections) {
      if (connection.subscription === null) continue;
      const changed: ObjectState = {};
      for (const [name, fields] of Object.entries(patch)) {
        if (!(name in connection.subscription)) continue;
        const wanted = connection.subscription[name] ?? null;
        const filtered = Object.fromEntries(
          Object.entries(fields).filter(([field]) => wanted === null || wanted.includes(field)),
        );
        if (Object.keys(filtered).length > 0) changed[name] = filtered;
      }
      if (Object.keys(changed).length > 0) {
        this.#send(connection, {
          method: 'notify_status_update',
          params: [changed, this.#eventtime],
        });
      }
    }
  }

  /** Moonraker keeps the last thousand lines of the console, stamped with its clock. */
  #storeGcode(message: string, type: 'command' | 'response'): void {
    const last = this.#gcodeStore.at(-1)?.time ?? 0;
    // Moonraker's clock tells every line apart; this one stands still between two ticks.
    this.#gcodeStore.push({ message, time: Math.max(this.#clockS, last + 1e-5), type });
    if (this.#gcodeStore.length > GCODE_STORE_SIZE) this.#gcodeStore.shift();
  }

  /** A command another program sent through Moonraker, such as Fluidd; it only shows in the store. */
  noteCommand(line: string): void {
    this.#storeGcode(line, 'command');
  }

  /** Moonraker restarts and forgets the console. */
  clearGcodeStore(): void {
    this.#gcodeStore.length = 0;
  }

  emitConsole(line: string): void {
    this.#storeGcode(line, 'response');
    this.#broadcast('notify_gcode_response', [line]);
  }

  setObjects(names: string[]): void {
    this.#objectNames = names;
  }

  setFileMetadata(filename: string, metadata: Record<string, unknown>): void {
    this.#metadata.set(filename, { filename, ...metadata });
  }

  /** Removes the `probe` object, as on a printer that levels without one. */
  withoutProbe(): void {
    this.#removeObject('probe');
  }

  /** Removes the `stepper_enable` object, as on a Klipper that does not report it. */
  withoutStepperEnable(): void {
    this.#removeObject('stepper_enable');
  }

  /** Removes the `exclude_object` object, as on a Klipper without `[exclude_object]`. */
  withoutExcludeObject(): void {
    this.#removeObject('exclude_object');
  }

  /** Removes the `bed_mesh` object, as on a printer without bed mesh compensation. */
  withoutBedMesh(): void {
    this.#removeObject('bed_mesh');
    delete (this.#objects.configfile as { settings: Record<string, unknown> }).settings.bed_mesh;
    this.#meshOnPrintStart = null;
  }

  /**
   * Saves a mesh as a profile (`profiles` in `bed_mesh`) without loading it, as one printer.cfg
   * already holds after a `SAVE_CONFIG`: nothing is pending for it.
   */
  setSavedProfile(name: string, matrix: MeshMatrix): void {
    const mesh = this.#bedMesh();
    const profile = {
      points: structuredClone(matrix),
      mesh_params: meshParams(matrix, MESH_MIN, MESH_MAX),
    };
    this.#saved.autosave.add(`bed_mesh ${name}`);
    this.#saved.profiles = { ...this.#saved.profiles, [name]: structuredClone(profile) };
    this.#autosave.add(`bed_mesh ${name}`);
    this.#updateBedMesh({
      profiles: { ...(mesh.profiles as Record<string, unknown>), [name]: profile },
    });
  }

  /**
   * Loads a saved profile, as `BED_MESH_PROFILE LOAD=` does: Klipper then reports its points in
   * `probed_matrix` just like a fresh mesh.
   */
  loadProfile(name: string): void {
    const profile = (this.#bedMesh().profiles as Record<string, { points: MeshMatrix }>)[name];
    if (profile === undefined) throw new Error(`Bed mesh profile "${name}" is not saved`);
    this.#updateBedMesh({
      profile_name: name,
      probed_matrix: structuredClone(profile.points),
      mesh_matrix: interpolate(profile.points),
    });
  }

  /** Makes the next `BED_MESH_CALIBRATE` probe `matrix`. */
  nextProbe(matrix: MeshMatrix): void {
    this.#nextProbe = structuredClone(matrix);
  }

  /** Makes the next `BED_MESH_CALIBRATE` fail with Klipper's `message`, as a probe that triggers early. */
  failNextProbe(message: string): void {
    this.#probeFailure = message;
  }

  /** Clears the active mesh, as `BED_MESH_CLEAR` does: an empty `probed_matrix`, no profile. */
  clearBedMesh(): void {
    this.#updateBedMesh({
      profile_name: '',
      mesh_min: [0, 0],
      mesh_max: [0, 0],
      probed_matrix: [],
      mesh_matrix: [],
    });
  }

  /**
   * Makes the next print start probe `matrix`, as a start macro that runs `BED_MESH_CALIBRATE` does:
   * `probed_matrix` changes once the print is under way. It applies to one start; `null` cancels it.
   * Like Klipper, the mesh is saved into the `default` profile and that profile becomes the active
   * one, in the same update.
   */
  probeOnPrintStart(matrix: MeshMatrix | null): void {
    this.#meshOnPrintStart = matrix === null ? null : structuredClone(matrix);
  }

  /**
   * Sets what `server.temperature_store` answers: per object `temperatures` (and for heaters
   * `targets` and `powers`), one value per second, newest last. `null` answers with an error.
   */
  setTemperatureStore(store: Record<string, Record<string, unknown[]>> | null): void {
    this.#temperatureStore = store;
  }

  /**
   * Takes `seconds` samples of the store, one per second, from the current state. Like Moonraker it
   * keeps sampling while Klipper is down, so the last values repeat there. It keeps 20 minutes.
   */
  sampleTemperatures(seconds = 1): void {
    for (const [name, fields] of Object.entries(this.#objects)) {
      if (typeof fields.temperature !== 'number') continue;
      const heater = 'target' in fields && 'power' in fields;
      const series =
        this.#samples[name] ??
        (heater ? { temperatures: [], targets: [], powers: [] } : { temperatures: [] });
      this.#samples[name] = series;
      for (let i = 0; i < seconds; i++) {
        series.temperatures?.push(fields.temperature);
        if (heater) {
          series.targets?.push(fields.target);
          series.powers?.push(fields.power);
        }
      }
      for (const values of Object.values(series)) values.splice(0, values.length - STORE_S);
    }
  }

  /**
   * Changes the host: Moonraker reports its CPU temperature about once a second
   * (`notify_proc_stat_update`) and every change of the throttle bits (`notify_cpu_throttled`).
   */
  setHost(change: Partial<SimHost>): void {
    const previous = this.#host;
    this.#host = { ...previous, ...change };
    this.#broadcast('notify_proc_stat_update', [
      {
        moonraker_stats: this.#moonrakerStats(),
        cpu_temp: this.#host.cpuTemp,
        network: NETWORK_STATS,
        system_cpu_usage: this.#cpuUsage(),
        system_memory: SYSTEM_MEMORY,
        websocket_connections: this.#connections.size,
      },
    ]);
    if (this.#host.throttledBits !== previous.throttledBits) {
      this.#broadcast('notify_cpu_throttled', [this.#throttledState()]);
    }
  }

  /** What `disk_usage` answers from now on. */
  setDisk(disk: { total: number; used: number; free: number }): void {
    this.#disk = disk;
  }

  /** Replaces the configuration files: path relative to the config folder → content. */
  setConfigFiles(files: Record<string, string>): void {
    this.#configFiles = new Map(Object.entries(files));
  }

  /** Keeps listing the file as it was but sends `content`, as a file that grew after the listing. */
  setConfigFileGrown(path: string, content: string): void {
    this.#grownConfigFiles.set(path, content);
  }

  /** Klipper's log, which Moonraker serves whole or, with `ranges`, by its last bytes. */
  setLog(content: string, { ranges = true }: { ranges?: boolean } = {}): void {
    this.#log = { content: Buffer.from(content), ranges };
  }

  /** Answers a download of the file with its headers and first byte, and never sends the rest. */
  setConfigFileStalling(path: string, stalling: boolean): void {
    if (stalling) this.#stallingConfigFiles.add(path);
    else this.#stallingConfigFiles.delete(path);
  }

  /** Lists the file as usual but answers a download of it with a 503, as a busy Moonraker may. */
  setConfigFileFailing(path: string, failing: boolean): void {
    if (failing) this.#failingConfigFiles.add(path);
    else this.#failingConfigFiles.delete(path);
  }

  /** What `server.info` lists as Moonraker's own warnings. */
  setWarnings(warnings: string[]): void {
    this.#warnings = [...warnings];
  }

  /** The webcams as `server.webcams.list` answers them now. */
  webcams(): Record<string, unknown>[] {
    return structuredClone(this.#webcams);
  }

  /** A value of Moonraker's database, as a client wrote it; undefined when there is none. */
  databaseItem(namespace: string, key: string): unknown {
    return structuredClone(this.#database.get(`${namespace}\u0000${key}`));
  }

  /** Writes a value into Moonraker's database, as a client such as Fluidd does. */
  setDatabaseItem(namespace: string, key: string, value: unknown): void {
    this.#database.set(`${namespace}\u0000${key}`, structuredClone(value));
  }

  /**
   * Adds a webcam, or changes the one its `uid` names keeping the fields left out, as Moonraker's
   * `server.webcams.post_item` does; a new one gets a uid.
   */
  #postWebcam(params: Record<string, unknown>): { webcam: Record<string, unknown> } {
    const uid = typeof params.uid === 'string' ? params.uid : null;
    const index = uid === null ? -1 : this.#webcams.findIndex((webcam) => webcam.uid === uid);
    if (uid !== null && index < 0) throw new RpcError(404, `Webcam ${uid} not found`);
    const before = index < 0 ? { ...WEBCAM_DEFAULTS, uid: randomUUID() } : this.#webcams[index];
    const webcam = { ...before, ...params };
    const clash = this.#webcams.some((other, at) => at !== index && other.name === webcam.name);
    if (clash) throw new RpcError(400, `Webcam ${String(webcam.name)} already exists`);
    if (index < 0) this.#webcams.push(webcam);
    else this.#webcams[index] = webcam;
    this.#broadcast('notify_webcams_changed', [{ webcams: structuredClone(this.#webcams) }]);
    return { webcam: structuredClone(webcam) };
  }

  #deleteWebcam(params: Record<string, unknown>): { webcam: Record<string, unknown> } {
    const index = this.#webcams.findIndex((webcam) => webcam.uid === params.uid);
    const webcam = this.#webcams[index];
    if (webcam === undefined) throw new RpcError(404, `Webcam ${String(params.uid)} not found`);
    this.#webcams.splice(index, 1);
    this.#broadcast('notify_webcams_changed', [{ webcams: structuredClone(this.#webcams) }]);
    return { webcam };
  }

  /**
   * Replaces the webcams `server.webcams.list` answers, with Moonraker's defaults for left-out fields,
   * and tells clients (`notify_webcams_changed`). Whatever the URLs say, the simulator itself serves
   * one camera at `/webcam/?action=stream` and `/webcam/?action=snapshot`.
   */
  setWebcams(webcams: Record<string, unknown>[]): void {
    this.#webcams = webcams.map((webcam) => ({ ...WEBCAM_DEFAULTS, ...webcam }));
    this.#broadcast('notify_webcams_changed', [{ webcams: structuredClone(this.#webcams) }]);
  }

  /** Changes the grams left on a spool of the simulated Spoolman. */
  setSpoolRemaining(id: number, remainingG: number): void {
    const spool = this.#spoolman?.spools.get(id);
    if (spool === undefined) throw new Error(`No simulated spool ${id}`);
    spool.remainingG = remainingG;
  }

  /** The spool active in the printer's Spoolman; null for none or without Spoolman. */
  activeSpoolId(): number | null {
    return this.#spoolman?.activeId ?? null;
  }

  /** Makes a spool the active one, as a person does in Spoolman or on the printer's screen, and tells clients. */
  setActiveSpool(id: number | null): void {
    const spoolman = this.#spoolman;
    if (spoolman === null) throw new Error('The simulated printer has no Spoolman');
    if (id !== null && !spoolman.spools.has(id)) throw new Error(`No simulated spool ${id}`);
    spoolman.activeId = id;
    const job = this.#job;
    if (id !== null && job?.spoolIds != null && !job.spoolIds.includes(id)) job.spoolIds.push(id);
    this.#broadcast('notify_active_spool_set', [{ spool_id: id }]);
  }

  /** Makes every Spoolman call fail, as Moonraker does while Spoolman cannot be reached. */
  setSpoolmanDown(down: boolean): void {
    this.#spoolmanDown = down;
  }

  /**
   * Loads filament into the runout sensor or runs out. Running out while a print runs pauses it, as
   * Klipper's `pause_on_runout` does, unless the sensor is switched off.
   */
  setFilament(present: boolean): void {
    const sensor = this.#objects[FILAMENT_SENSOR];
    const runout =
      !present && sensor?.enabled === true && this.#objects.print_stats?.state === 'printing';
    const macro = this.#objects['gcode_macro _PB_RUNOUT'] as { extra_mm?: number } | undefined;
    if (runout && this.#runoutRunsMacro() && (macro?.extra_mm ?? 0) > 0) {
      this.setStatus({
        [FILAMENT_SENSOR]: { filament_detected: present },
        'gcode_macro _PB_RUNOUT': { start_mm: this.#realFilamentUsed() },
      });
      return;
    }
    this.setStatus({
      [FILAMENT_SENSOR]: { filament_detected: present },
      ...(runout ? this.#pausing() : {}),
    });
    if (runout && this.#pauseMacroDisablesSensor) this.setFilamentSensorEnabled(false);
  }

  /**
   * Makes every pause set the nozzle's target to 0 before it pauses, as some printers' PAUSE and
   * runout macros do (notifications plan H20).
   */
  setPauseMacroHeaterOff(on: boolean): void {
    this.#pauseMacroHeaterOff = on;
  }

  /** What a pause changes besides the job's state: the nozzle, when the macro switches it off. */
  #pausing(): ObjectState {
    return {
      ...(this.#pauseMacroHeaterOff ? { extruder: { target: 0 } } : {}),
      print_stats: { state: 'paused' },
    };
  }

  /**
   * Makes the printer's PAUSE macro turn the runout sensor off, as some printers do with
   * `SET_FILAMENT_SENSOR ENABLE=0`; a runout pause then switches the sensor off in a later update.
   */
  setPauseMacroDisablesSensor(on: boolean): void {
    this.#pauseMacroDisablesSensor = on;
  }

  /** Powers every stepper or none, as homing does and `M84` undoes. */
  setSteppersEnabled(enabled: boolean): void {
    this.setStatus({ stepper_enable: steppersEnabled(enabled, this.#steppers) });
  }

  /** Switches the runout sensor on or off, as `SET_FILAMENT_SENSOR ENABLE=` does. */
  setFilamentSensorEnabled(enabled: boolean): void {
    this.setStatus({ [FILAMENT_SENSOR]: { enabled } });
  }

  /** Sets the `drv_status` of a TMC driver, such as `{ otpw: 1 }` for an overheating warning. */
  setDriverStatus(stepper: string, drvStatus: Record<string, number> | null): void {
    this.setStatus({ [`tmc2209 ${stepper}`]: { drv_status: drvStatus } });
  }

  /**
   * Answers one method `ms` late, with what was true when the request arrived, as a busy host does.
   */
  delay(method: string, ms: number): void {
    this.#delays.set(method, ms);
  }

  /**
   * Starts a long G-code command, such as the bed mesh a start macro probes. Until
   * `finishLongCommand`, every request that goes through Klipper's G-code queue (a cancel, a pause,
   * a resume, a script) waits behind it, as in Klipper. An emergency stop goes out at once and leaves
   * them waiting with no answer, as the farm's printer did on 17.11; a restart takes Klipper away,
   * and then Moonraker fails them with `Klippy Disconnected`.
   */
  beginLongCommand(name = 'BED_MESH_CALIBRATE'): void {
    this.#long = { name, waiting: [] };
  }

  /** Ends the long command; what waited behind it runs in order. */
  finishLongCommand(): void {
    const long = this.#long;
    this.#long = null;
    for (const request of long?.waiting ?? []) request.run();
  }

  /** The long command under way, or null. */
  get longCommand(): string | null {
    return this.#long?.name ?? null;
  }

  /** Stops answering one method, as an overloaded or wedged host would. */
  ignore(method: string): void {
    this.#ignored.add(method);
  }

  unignore(method: string): void {
    this.#ignored.delete(method);
  }

  /** Stops answering anything while keeping sockets open, like a half-open TCP link. */
  freeze(): void {
    this.#frozen = true;
  }

  /**
   * Sends this status change right before the next subscribe reply, which then still carries the old
   * state: the order a busy Moonraker can produce.
   */
  queueStatusOnSubscribe(patch: ObjectState): void {
    this.#onSubscribe = patch;
  }

  /**
   * Applies this status change when a subscribed client sends its next request, before that request
   * is answered: what the printer does right after the client connected, such as a print start.
   */
  queueStatusAfterSubscribe(patch: ObjectState): void {
    this.#afterSubscribe = patch;
  }

  /**
   * Takes the printer off the network, as a power cut or a dead router at its location would: every
   * client connection drops and every new one is cut at once, until `setOffline(false)`. The printer
   * keeps its state, so it comes back as it was.
   */
  setOffline(offline: boolean): void {
    this.#offline = offline;
    if (offline) this.dropConnections();
  }

  /** How many connections arrived while the printer was off the network. */
  get offlineAttempts(): number {
    return this.#offlineAttempts;
  }

  /** Closes every client connection, as a Moonraker restart would. */
  dropConnections(): void {
    for (const connection of this.#connections) connection.socket.terminate();
    this.#connections.clear();
  }

  async stop(): Promise<void> {
    this.dropConnections();
    for (const stream of this.#streams) stream.destroy();
    this.#streams.clear();
    await new Promise<void>((resolve) => this.#wss.close(() => resolve()));
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  #removeObject(name: string): void {
    delete this.#objects[name];
    if (this.#objectNames !== null) this.#objectNames = this.#objectNames.filter((n) => n !== name);
  }

  #bedMesh(): Record<string, unknown> {
    const mesh = this.#objects.bed_mesh;
    if (mesh === undefined) throw new Error('This simulated printer has no bed mesh');
    return mesh;
  }

  /** Changes the bed mesh; like Klipper, tells subscribers only about fields whose value changed. */
  #updateBedMesh(patch: Record<string, unknown>): void {
    const mesh = this.#bedMesh();
    const changed = Object.fromEntries(
      Object.entries(patch).filter(([field, value]) => !isDeepStrictEqual(mesh[field], value)),
    );
    if (Object.keys(changed).length > 0) this.#applyStatus({ bed_mesh: changed });
  }

  #accept(socket: WebSocket): void {
    const connection: Connection = {
      socket,
      identified: false,
      authorized: false,
      subscription: null,
    };
    this.#connections.add(connection);
    socket.on('close', () => this.#connections.delete(connection));
    socket.on('message', (data) => {
      let request: { id?: number; method?: string; params?: unknown };
      try {
        request = JSON.parse(String(data));
      } catch {
        return;
      }
      const method = request.method ?? '';
      this.received.push({ method, params: request.params });
      if (this.#frozen || this.#ignored.has(method)) return;
      if (this.#afterSubscribe !== null && connection.subscription !== null) {
        const patch = this.#afterSubscribe;
        this.#afterSubscribe = null;
        this.setStatus(patch);
      }
      if (method === 'printer.print.start') {
        const { filename } = (request.params ?? {}) as { filename?: unknown };
        this.printStarts.push(String(filename));
        if (this.#nextPrintStartFails === 'silent') {
          this.#nextPrintStartFails = null;
          return;
        }
      }
      if (method === 'printer.gcode.script') {
        const { script } = (request.params ?? {}) as { script?: unknown };
        if (typeof script === 'string' && script.trim() !== '') this.noteCommand(script);
      }
      const fail = (error: unknown) => {
        const { code, message } =
          error instanceof RpcError ? error : new RpcError(500, String(error));
        if (socket.readyState === socket.OPEN) {
          this.#send(connection, { id: request.id, error: { code, message } });
        }
      };
      const answer = (result: unknown) => {
        const delay = this.#delays.get(method);
        if (delay === undefined) this.#send(connection, { id: request.id, result });
        else
          setTimeout(() => {
            if (socket.readyState === socket.OPEN)
              this.#send(connection, { id: request.id, result });
          }, delay);
      };
      try {
        const result = this.#handle(
          connection,
          method,
          (request.params ?? {}) as Record<string, unknown>,
        );
        // A command that takes time on a real printer answers once it is done.
        if (result instanceof Promise) {
          result.then((settled) => {
            if (socket.readyState === socket.OPEN) answer(settled);
          }, fail);
        } else answer(result);
      } catch (error) {
        fail(error);
      }
    });
  }

  #handle(connection: Connection, method: string, params: Record<string, unknown>): unknown {
    if (!METHODS.has(method)) {
      throw new RpcError(-32601, `Method not found: ${method}`);
    }
    if (method === 'server.connection.identify') {
      const keyMatches = this.#apiKey === null || params.api_key === this.#apiKey;
      // Real Moonraker accepts identify without valid credentials and rejects later calls instead.
      if (!keyMatches && !this.#lenientIdentify) {
        throw new RpcError(401, 'Unauthorized');
      }
      connection.identified = true;
      connection.authorized = keyMatches;
      return { connection_id: 1 };
    }
    if (this.#apiKey !== null && !connection.authorized) {
      throw new RpcError(401, 'Unauthorized');
    }
    const long = this.#long;
    if (long !== null && QUEUED_BEHIND_GCODE.has(method)) {
      return new Promise((resolve, reject) => {
        long.waiting.push({
          run: () => {
            try {
              resolve(this.#handle(connection, method, params));
            } catch (error) {
              reject(error);
            }
          },
          drop: reject,
        });
      });
    }
    switch (method) {
      case 'server.info':
        return {
          klippy_connected: this.#klippy !== 'disconnected',
          klippy_state: this.#klippy,
          components: [
            'webcam',
            ...(this.#hasHistory ? ['history'] : []),
            'file_manager',
            ...(this.#spoolman === null ? [] : ['spoolman']),
            ...((this.#lights?.devices.size ?? 0) > 0 ? ['power'] : []),
            ...((this.#lights?.strips.size ?? 0) > 0 ? ['wled'] : []),
          ],
          failed_components: [],
          warnings: [...this.#warnings],
          moonraker_version: 'v0.9.3-sim',
          api_version: [1, 5, 0],
          api_version_string: '1.5.0',
        };
      case 'printer.info':
        return {
          state: this.#klippy,
          state_message: this.#stateMessage,
          hostname: 'mittens',
          software_version: 'v0.12.0-sim',
          cpu_info: '4 core ARM',
        };
      case 'machine.system_info':
        return { system_info: SYSTEM_INFO };
      case 'server.files.list': {
        if (params.root === 'gcodes') return this.files.all();
        if (params.root !== 'config') return [];
        return [...this.#configFiles]
          .map(([path, content]) => ({
            path,
            modified: CONFIG_MODIFIED_S,
            size: Buffer.byteLength(content),
            permissions: 'rw',
          }))
          .sort((a, b) => a.path.localeCompare(b.path));
      }
      case 'server.files.get_directory': {
        const failure = this.#failures.get(method);
        if (failure !== undefined) throw new RpcError(500, failure);
        const dir = String(params.path ?? 'gcodes').replace(/^gcodes\/?/, '');
        // Moonraker answers a missing folder with 400, not 404.
        if (!this.files.hasDir(dir)) throw new RpcError(400, `Directory does not exist (${dir})`);
        return {
          ...this.files.list(dir, params.extended === true),
          disk_usage: this.files.disk() ?? this.#disk,
          root_info: { name: 'gcodes', permissions: 'rw' },
        };
      }
      case 'printer.objects.list':
        return { objects: this.#objectNames ?? Object.keys(this.#objects) };
      case 'printer.objects.query':
        return {
          eventtime: this.#eventtime,
          status: pick(this.#objects, this.#subscriptionParam(params)),
        };
      case 'printer.objects.subscribe': {
        if (this.#klippy !== 'ready') {
          throw new RpcError(503, 'Klippy Disconnected');
        }
        const subscription = this.#subscriptionParam(params);
        connection.subscription = subscription;
        const reply = { eventtime: this.#eventtime, status: pick(this.#objects, subscription) };
        if (this.#onSubscribe !== null) {
          const patch = this.#onSubscribe;
          this.#onSubscribe = null;
          this.setStatus(patch);
        }
        return reply;
      }
      case 'server.files.move': {
        const inGcodes = (value: unknown) => String(value).replace(/^gcodes\//, '');
        const [source, dest] = [inGcodes(params.source), inGcodes(params.dest)];
        if (source === this.files.inUse || dest === this.files.inUse) {
          throw new RpcError(403, 'File is loaded, move not permitted');
        }
        if (!this.files.move(source, dest)) throw new RpcError(404, `No file ${source}`);
        return {
          item: this.files.item(dest),
          source_item: { path: source, root: 'gcodes' },
          action: 'move_file',
        };
      }
      case 'server.files.delete_file': {
        const path = String(params.path).replace(/^gcodes\//, '');
        if (path === this.files.inUse)
          throw new RpcError(403, 'File is loaded, delete not permitted');
        if (this.files.get(path) === null) throw new RpcError(404, `No file ${path}`);
        this.files.delete(path);
        return { item: { path, root: 'gcodes' }, action: 'delete_file' };
      }
      case 'printer.print.start':
        this.startPrint(String(params.filename ?? ''));
        return 'ok';
      case 'printer.print.resume':
        this.resumePrint();
        return 'ok';
      case 'printer.print.pause':
        this.pausePrint();
        return 'ok';
      case 'printer.print.cancel':
        if (this.#job === null) throw new RpcError(400, 'No print to cancel');
        this.finishPrint('cancelled');
        return 'ok';
      case 'printer.emergency_stop': {
        const failure = this.#failures.get(method);
        if (failure !== undefined) throw new RpcError(500, failure);
        if (this.#klippy === 'disconnected') throw new RpcError(503, 'Klippy Disconnected');
        this.#restart = null;
        this.setKlippy('shutdown', 'Shutdown due to webhooks request');
        if (this.#job === null) this.#runLine('TURN_OFF_HEATERS');
        else this.finishPrint('error');
        return 'ok';
      }
      case 'printer.restart':
      case 'printer.firmware_restart': {
        const failure = this.#failures.get(method);
        if (failure !== undefined) throw new RpcError(500, failure);
        // Moonraker takes a Klipper that is away as restarting already.
        if (this.#klippy === 'disconnected') return 'ok';
        this.#beginRestart(method === 'printer.firmware_restart');
        return 'ok';
      }
      case 'server.history.list': {
        if (!this.#hasHistory) throw new RpcError(-32601, `Method not found: ${method}`);
        const since = typeof params.since === 'number' ? params.since : -Infinity;
        const before = typeof params.before === 'number' ? params.before : null;
        // As Moonraker does: `since` goes by the start, `before` by the end, both strictly, so a
        // job that has not ended is never before anything.
        const matching = this.#history.filter(
          (job) =>
            job.startedS > since &&
            (before === null || (job.endedS !== null && job.endedS < before)),
        );
        if (params.order !== 'asc') matching.reverse();
        const start = Number(params.start ?? 0);
        const jobs = matching
          .slice(start, start + Number(params.limit ?? DEFAULT_HISTORY_LIMIT))
          .map((job) => ({
            job_id: job.id,
            filename: job.filename,
            status: job.status,
            start_time: job.startedS,
            end_time: job.endedS,
            print_duration: job.printedS,
            // As Moonraker: the time since the start, pauses included, up to the end or now.
            total_duration: (job.endedS ?? this.#clockS) - job.startedS,
            filament_used: job.filamentMm ?? this.#filamentUsed(job),
            auxiliary_data:
              job.spoolIds === null
                ? []
                : [
                    {
                      provider: 'spoolman',
                      name: 'spool_ids',
                      value: [...job.spoolIds],
                      description: 'Spool IDs used',
                      units: null,
                    },
                  ],
          }));
        return { count: jobs.length, jobs };
      }
      case 'server.files.metadata': {
        const metadata = this.#metadata.get(String(params.filename));
        if (metadata === undefined) throw new RpcError(404, 'Metadata not available');
        return metadata;
      }
      case 'server.webcams.list':
        return { webcams: structuredClone(this.#webcams) };
      case 'server.webcams.post_item':
        return this.#postWebcam(params);
      case 'server.webcams.delete_item':
        return this.#deleteWebcam(params);
      case 'server.database.get_item': {
        const namespace = String(params.namespace ?? '');
        const key = String(params.key ?? '');
        const value = this.#database.get(`${namespace}\u0000${key}`);
        if (value === undefined) {
          throw new RpcError(404, `Key '${key}' in namespace '${namespace}' not found`);
        }
        return { namespace, key, value: structuredClone(value) };
      }
      case 'server.database.post_item': {
        const namespace = String(params.namespace ?? '');
        const key = String(params.key ?? '');
        this.#database.set(`${namespace}\u0000${key}`, structuredClone(params.value));
        return { namespace, key, value: params.value };
      }
      case 'server.temperature_store':
        return this.#temperatureStoreReply();
      case 'server.gcode_store': {
        const count = typeof params.count === 'number' ? params.count : GCODE_STORE_SIZE;
        return { gcode_store: this.#gcodeStore.slice(-count) };
      }
      case 'printer.gcode.help':
        if (this.#klippy === 'disconnected') throw new RpcError(503, 'Klippy Disconnected');
        return {
          ...GCODE_HELP,
          ...Object.fromEntries(
            Object.keys(this.#objects)
              .filter((name) => name.startsWith('gcode_macro '))
              .map((name) => [name.slice('gcode_macro '.length).toUpperCase(), 'G-Code macro']),
          ),
        };
      case 'machine.proc_stats':
        return {
          moonraker_stats: [this.#moonrakerStats()],
          throttled_state: this.#throttledState(),
          cpu_temp: this.#host.cpuTemp,
          network: NETWORK_STATS,
          system_cpu_usage: this.#cpuUsage(),
          system_memory: SYSTEM_MEMORY,
          system_uptime: UPTIME_S,
          websocket_connections: this.#connections.size,
        };
      case 'server.spoolman.get_spool_id':
      case 'server.spoolman.proxy':
      case 'server.spoolman.post_spool_id':
        return this.#spoolmanCall(method, params);
      case 'printer.gcode.script':
      case 'machine.device_power.devices':
      case 'machine.device_power.post_device':
      case 'machine.wled.strips':
      case 'machine.wled.post_strip':
        return this.#lightCall(method, params);
      default:
        throw new RpcError(-32601, `Method not found: ${method}`);
    }
  }

  #addLights(lights: SimLights): void {
    const state: SimLightState = {
      pins: new Map(),
      leds: new Map(),
      macros: [...(lights.macros ?? [])],
      devices: new Map(),
      strips: new Map(),
    };
    const settings = (this.#objects.configfile as { settings: Record<string, unknown> }).settings;
    for (const [name, pin] of Object.entries(lights.pins ?? {})) {
      const section = pin.section ?? 'output_pin';
      state.pins.set(name, { pwm: section === 'pwm_tool' || pin.pwm, section });
      this.#objects[`${section} ${name}`] = { value: 0 };
      settings[`${section} ${name}`] = { pin: 'PA1', pwm: section === 'pwm_tool' || pin.pwm };
    }
    for (const [name, led] of Object.entries(lights.leds ?? {})) {
      state.leds.set(name, led.section);
      this.#objects[`${led.section} ${name}`] = { color_data: [[0, 0, 0, 0]] };
      settings[`${led.section} ${name}`] = ledSettings(led.section, led.channels ?? 'rgb');
    }
    for (const name of state.macros) {
      this.#objects[`gcode_macro ${name}`] = {};
      settings[`gcode_macro ${name.toLowerCase()}`] = { gcode: '' };
    }
    for (const [name, device] of Object.entries(lights.devices ?? {})) {
      state.devices.set(name, {
        type: device.type ?? 'gpio',
        lockedWhilePrinting: device.lockedWhilePrinting ?? false,
        on: false,
      });
    }
    for (const name of lights.strips ?? []) state.strips.set(name, { on: false, brightness: 255 });
    this.#lights = state;
  }

  /** Makes `method` fail with `message` until it is called with null; for commands that act. */
  fail(method: string, message: string | null): void {
    if (message === null) this.#failures.delete(method);
    else this.#failures.set(method, message);
  }

  /** A light as the simulator holds it, for tests: a pin's value, an LED's colours, a device's or strip's state. */
  light(name: string): unknown {
    const lights = this.#lights;
    if (lights === null) return undefined;
    const pin = lights.pins.get(name);
    if (pin !== undefined) return this.#objects[`${pin.section} ${name}`]?.value;
    const led = lights.leds.get(name);
    if (led !== undefined) return this.#objects[`${led} ${name}`]?.color_data;
    const device = lights.devices.get(name);
    if (device !== undefined) return device.on ? 'on' : 'off';
    const strip = lights.strips.get(name);
    if (strip !== undefined) return { ...strip };
    return undefined;
  }

  /**
   * Sets an LED's colours as a command typed at the printer would, red, green, blue and white from 0
   * to 1; like Klipper, an LED keeps a value even for a channel it has no pin for.
   */
  setLed(name: string, colour: [number, number, number, number]): void {
    const section = this.#lights?.leds.get(name);
    if (section === undefined) throw new Error(`No LED ${name}`);
    this.#objects[`${section} ${name}`] = { color_data: [colour] };
  }

  /** Sets a pin as the printer itself would, such as a print start that lights the room. */
  setPin(name: string, value: number): void {
    const pin = this.#lights?.pins.get(name);
    if (pin === undefined) throw new Error(`No pin ${name}`);
    this.#objects[`${pin.section} ${name}`] = { value };
  }

  #lightCall(method: string, params: Record<string, unknown>): unknown {
    const failure = this.#failures.get(method);
    if (failure !== undefined) {
      if (method === 'printer.gcode.script') this.emitConsole(`!! ${failure}`);
      throw new RpcError(500, failure);
    }
    const lights = this.#lights;
    if (method === 'printer.gcode.script') {
      if (this.#klippy !== 'ready') throw new RpcError(503, 'Klippy Disconnected');
      return this.#runScript(String(params.script ?? '').split('\n'));
    }
    if (method === 'machine.device_power.devices') {
      if (lights === null || lights.devices.size === 0)
        throw new RpcError(-32601, `Method not found: ${method}`);
      return {
        devices: [...lights.devices].map(([device, value]) => ({
          device,
          status: value.on ? 'on' : 'off',
          locked_while_printing: value.lockedWhilePrinting,
          type: value.type,
        })),
      };
    }
    if (method === 'machine.device_power.post_device') {
      const device = lights?.devices.get(String(params.device));
      if (device === undefined)
        throw new RpcError(404, `No valid power device named ${String(params.device)}`);
      if (device.lockedWhilePrinting && this.#objects.print_stats?.state === 'printing') {
        throw new RpcError(
          400,
          `Unable to change power for ${String(params.device)} while printing`,
        );
      }
      const action = params.action;
      device.on = action === 'toggle' ? !device.on : action === 'on';
      return { [String(params.device)]: device.on ? 'on' : 'off' };
    }
    const strips = lights?.strips;
    if (strips === undefined || strips.size === 0)
      throw new RpcError(-32601, `Method not found: ${method}`);
    const view = (name: string, strip: { on: boolean; brightness: number }) => ({
      strip: name,
      status: strip.on ? 'on' : 'off',
      chain_count: 30,
      preset: -1,
      brightness: strip.brightness,
      intensity: -1,
      speed: -1,
      error: null,
    });
    if (method === 'machine.wled.strips') {
      return {
        strips: Object.fromEntries([...strips].map(([name, strip]) => [name, view(name, strip)])),
      };
    }
    const name = String(params.strip);
    const strip = strips.get(name);
    if (strip === undefined) throw new RpcError(404, `No valid strip named ${name}`);
    strip.on = params.action === 'toggle' ? !strip.on : params.action === 'on';
    if (typeof params.brightness === 'number') strip.brightness = params.brightness;
    return { [name]: view(name, strip) };
  }

  /** `EXCLUDE_OBJECT NAME=…` skips an object of the print; `RESET=1` forgets what was skipped. */
  #excludeObject(line: string): void {
    if (this.#objects.exclude_object === undefined) {
      throw new RpcError(400, 'Unknown command:"EXCLUDE_OBJECT"');
    }
    if (/\bRESET=1\b/.test(line)) {
      this.#applyStatus({ exclude_object: { excluded_objects: [] } });
      return;
    }
    this.excludeObject(objectNameOf(line, 'EXCLUDE_OBJECT') ?? '');
  }

  /**
   * `EXCLUDE_OBJECT_DEFINE NAME=…` adds an object, as a print file's header does; `RESET=1` forgets
   * every object and what was skipped.
   */
  #defineObject(line: string, args: Record<string, string>): void {
    const state = this.#objects.exclude_object as { objects: DefinedObject[] } | undefined;
    if (state === undefined) throw new RpcError(400, 'Unknown command:"EXCLUDE_OBJECT_DEFINE"');
    if (args.RESET !== undefined) {
      this.#applyStatus({ exclude_object: excludeObjectState() });
      return;
    }
    const object = definedObject(line);
    if (object === null) return;
    const objects = [...state.objects, object].sort((a, b) => a.name.localeCompare(b.name));
    this.#applyStatus({ exclude_object: { objects } });
  }

  /** Skips an object of the print, as `EXCLUDE_OBJECT NAME=…` does. */
  excludeObject(name: string): void {
    const state = this.#objects.exclude_object as
      | { objects: Array<{ name: string }>; excluded_objects: string[] }
      | undefined;
    if (state === undefined) throw new RpcError(400, 'Unknown command:"EXCLUDE_OBJECT"');
    // Klipper upper-cases the names a file defines and the names it is asked to skip.
    const skipped = name.toUpperCase();
    if (!state.objects.some((object) => object.name === skipped)) {
      throw new RpcError(400, `Unknown object '${name}'`);
    }
    if (state.excluded_objects.includes(skipped)) return;
    this.#applyStatus({
      exclude_object: { excluded_objects: [...state.excluded_objects, skipped] },
    });
  }

  /** Sets the object the print is on now, as Klipper's `current_object`; null between objects. */
  setCurrentObject(name: string | null): void {
    if (this.#objects.exclude_object === undefined) return;
    this.#applyStatus({
      exclude_object: { current_object: name === null ? null : name.toUpperCase() },
    });
  }

  /**
   * Runs the lines of a script in order. A line that takes time on a real printer, measuring the bed
   * screws, makes the answer a promise that settles once it and the lines after it have run.
   */
  #runScript(lines: string[]): unknown {
    for (const [index, line] of lines.entries()) {
      this.sentScripts.push(line);
      if (line.trim().toUpperCase() === 'SCREWS_TILT_CALCULATE') {
        const rest = lines.slice(index + 1);
        return this.#screwsTilt()
          .catch((error: unknown) => this.#answerError(error))
          .then(() => this.#runScript(rest));
      }
      try {
        this.#runLine(line);
      } catch (error) {
        this.#answerError(error);
      }
    }
    return 'ok';
  }

  /**
   * What Klipper says of a line it did not run (`klippy/gcode.py`): an unknown command is a line on
   * the console and the script goes on; any other error is on the console too and ends the script.
   */
  #answerError(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    if (message.startsWith('Unknown command:')) {
      this.emitConsole(`// ${message}`);
      return;
    }
    this.emitConsole(`!! ${message}`);
    throw error;
  }

  /** The commands a person types at a console that only ask or say something; false for others. */
  #runConsoleLine(command: string, line: string): boolean {
    const heat = (name: string) => {
      const heater = this.#objects[name] as { temperature?: number; target?: number } | undefined;
      return `${(heater?.temperature ?? 0).toFixed(1)} /${(heater?.target ?? 0).toFixed(1)}`;
    };
    switch (command) {
      case 'M105':
        this.emitConsole(`B:${heat('heater_bed')} T0:${heat('extruder')}`);
        return true;
      case 'M114': {
        const [x = 0, y = 0, z = 0, e = 0] = (this.#objects.toolhead as { position: number[] })
          .position;
        this.emitConsole(`X:${x.toFixed(3)} Y:${y.toFixed(3)} Z:${z.toFixed(3)} E:${e.toFixed(3)}`);
        return true;
      }
      case 'STATUS':
        this.emitConsole('// Klipper state: Ready');
        return true;
      case 'ECHO':
        this.emitConsole(`// ${line}`);
        return true;
      case 'M118':
        this.emitConsole(`echo: ${line.slice(command.length).trim()}`);
        return true;
      default:
        return QUIET_COMMANDS.has(command);
    }
  }

  /**
   * `SCREWS_TILT_CALCULATE` as Klipper runs it: the probe touches the bed over each screw in turn,
   * a console line each, then Klipper says how far to turn every screw from the first and keeps the
   * same in `screws_tilt_adjust`.
   */
  async #screwsTilt(): Promise<void> {
    const settings = (this.#objects.configfile as { settings: Record<string, unknown> }).settings;
    const section = settings.screws_tilt_adjust as Record<string, unknown> | undefined;
    if (section === undefined || this.#objects.screws_tilt_adjust === undefined) {
      throw new RpcError(400, 'Unknown command:"SCREWS_TILT_CALCULATE"');
    }
    this.#requireHomed('XYZ');
    const screws: Array<{ x: number; y: number; name: string }> = [];
    for (let n = 1; Array.isArray(section[`screw${n}`]); n++) {
      const [x = 0, y = 0] = section[`screw${n}`] as number[];
      const name = section[`screw${n}_name`];
      screws.push({ x, y, name: typeof name === 'string' ? name : `screw at ${x},${y}` });
    }
    const heights = screws.map((_, index) => this.#screwHeights[index] ?? 2.4);
    for (const [index, screw] of screws.entries()) {
      await new Promise((resolve) => setTimeout(resolve, this.#screwProbeMs));
      this.emitConsole(
        `// probe: at ${screw.x.toFixed(3)},${screw.y.toFixed(3)} bed will contact at z=${(heights[index] ?? 0).toFixed(6)}`,
      );
    }
    const clockwise = String(section.screw_thread ?? 'CW-M3').startsWith('CW');
    const turnMm = SCREW_TURN_MM[String(section.screw_thread ?? 'CW-M3').slice(-2)] ?? 0.5;
    const base = heights[0] ?? 0;
    const results: Record<string, unknown> = {};
    this.emitConsole(
      '// 01:20 means 1 full turn and 20 minutes, CW=clockwise, CCW=counter-clockwise',
    );
    for (const [index, screw] of screws.entries()) {
      const z = heights[index] ?? 0;
      const at = `x=${screw.x.toFixed(1)}, y=${screw.y.toFixed(1)}, z=${z.toFixed(5)}`;
      if (index === 0) {
        this.emitConsole(`// ${screw.name} (base) : ${at}`);
        results.screw1 = { z, sign: clockwise ? 'CW' : 'CCW', adjust: '00:00', is_base: true };
        continue;
      }
      const diff = base - z;
      const turns = Math.abs(diff) < 0.001 ? 0 : diff / turnMm;
      const sign = clockwise === turns >= 0 ? 'CW' : 'CCW';
      const full = Math.trunc(Math.abs(turns));
      const minutes = Math.round((Math.abs(turns) - full) * 60);
      const adjust = `${String(full).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
      this.emitConsole(`// ${screw.name} : ${at} : adjust ${sign} ${adjust}`);
      results[`screw${index + 1}`] = { z, sign, adjust, is_base: false };
    }
    this.#applyStatus({ screws_tilt_adjust: { results } });
  }

  /** Runs one line of a light script: `SET_PIN`, `SET_LED` or a macro; anything else is unknown. */
  #runLine(line: string): void {
    const lights = this.#lights;
    const words = line.trim().split(/\s+/);
    const command = (words[0] ?? '').toUpperCase();
    if (command === 'M117') {
      const message = line.trim().slice(command.length).trim();
      this.#applyStatus({ display_status: { message: message === '' ? null : message } });
      return;
    }
    const args = Object.fromEntries(
      words.slice(1).map((word) => {
        const [key = '', value = ''] = word.split('=');
        return [key.toUpperCase(), value];
      }),
    );
    if (command === 'SET_GCODE_VARIABLE') {
      const name = `gcode_macro ${args.MACRO ?? ''}`;
      if (this.#objects[name] === undefined)
        throw new RpcError(400, `Unknown macro '${args.MACRO}'`);
      const variable = (args.VARIABLE ?? '').toLowerCase();
      if (!(variable in this.#objects[name]))
        throw new RpcError(400, `Unknown gcode_macro variable '${variable}'`);
      this.#applyStatus({ [name]: { [variable]: literal(args.VALUE) } });
      return;
    }
    if (command === 'SAVE_VARIABLE' && this.#objects.save_variables !== undefined) {
      const { variables } = this.#objects.save_variables as { variables?: ObjectState[string] };
      const name = (args.VARIABLE ?? '').toLowerCase();
      this.#applyStatus({
        save_variables: { variables: { ...variables, [name]: literal(args.VALUE) } },
      });
      return;
    }
    if (command === 'EXCLUDE_OBJECT') {
      this.#excludeObject(line.trim());
      return;
    }
    if (command === 'EXCLUDE_OBJECT_DEFINE') {
      this.#defineObject(line.trim(), args);
      return;
    }
    // A dwell: the sim's time moves only with `tick`.
    if (command === 'G4') return;
    if (command === 'SET_HEATER_TEMPERATURE') {
      this.#setHeater(args.HEATER ?? '', Number(args.TARGET));
      return;
    }
    if (command === 'G28') {
      if (this.#homingFailure !== null) throw new RpcError(400, this.#homingFailure);
      const max = (this.#objects.toolhead as { axis_maximum: number[] }).axis_maximum;
      this.#applyStatus({
        toolhead: { homed_axes: 'xyz', position: [max[0] ?? 0, max[1] ?? 0, 0, 0] },
        stepper_enable: steppersEnabled(true, this.#steppers),
      });
      return;
    }
    if (command === 'M104' || command === 'M140') {
      const target = words.slice(1).find((word) => word.toUpperCase().startsWith('S'));
      this.#setHeater(
        command === 'M104' ? 'extruder' : 'heater_bed',
        Number(target?.slice(1) ?? 0),
      );
      return;
    }
    if (command === 'RESTART' || command === 'FIRMWARE_RESTART') {
      this.#beginRestart(command === 'FIRMWARE_RESTART');
      return;
    }
    if (command === 'TURN_OFF_HEATERS') {
      for (const name of Object.keys(this.#objects)) {
        if (name === 'extruder' || name === 'heater_bed' || name.startsWith('heater_generic ')) {
          this.#applyStatus({ [name]: { target: 0 } });
        }
      }
      return;
    }
    if (this.#runConsoleLine(command, line.trim())) return;
    if (this.#runControlLine(command, args, words.slice(1))) return;
    if (command === 'SET_PIN') {
      const pin = lights?.pins.get(args.PIN ?? '');
      if (pin === undefined) throw new RpcError(400, `Pin '${args.PIN}' is not a valid pin name`);
      this.#objects[`${pin.section} ${args.PIN}`] = { value: Number(args.VALUE) };
      return;
    }
    if (command === 'SET_LED') {
      const section = lights?.leds.get(args.LED ?? '');
      if (section === undefined) throw new RpcError(400, `Unknown LED '${args.LED}'`);
      const colour = ['RED', 'GREEN', 'BLUE', 'WHITE'].map((key) => Number(args[key] ?? 0));
      this.#objects[`${section} ${args.LED}`] = { color_data: [colour] };
      return;
    }
    if (this.#loops !== false && command === 'SDCARD_LOOP_DESIST') {
      if (this.#loops !== 'deaf' && this.#job?.loops != null) this.#job.loops.open = [];
      return;
    }
    if (lights?.macros.some((macro) => macro.toUpperCase() === command)) return;
    if (this.#objects[`gcode_macro ${words[0] ?? ''}`] !== undefined || this.#hasMacro(command)) {
      this.macroRuns.push(line.trim());
      return;
    }
    throw new RpcError(400, `Unknown command:"${command}"`);
  }

  #hasMacro(command: string): boolean {
    return Object.keys(this.#objects).some(
      (name) => name.toUpperCase() === `GCODE_MACRO ${command}`,
    );
  }

  /** Filament fed by a `G1` that only extrudes, in millimetres; a cold nozzle refuses it as Klipper does. */
  fedMm = 0;

  #extrude(mm: number): void {
    const tool = String((this.#objects.toolhead as { extruder?: string }).extruder ?? 'extruder');
    const { temperature = 0 } = (this.#objects[tool] ?? {}) as { temperature?: number };
    if (temperature < MIN_EXTRUDE_C) throw new RpcError(400, 'Extrude below minimum temp');
    this.fedMm += mm;
  }

  #requireHomed(axes: string): void {
    const homed = String((this.#objects.toolhead as { homed_axes: string }).homed_axes);
    for (const axis of axes) {
      if (!homed.includes(axis.toLowerCase()))
        throw new RpcError(400, 'Must home axis first: 0.000 0.000 0.000 [0.000]');
    }
  }

  /**
   * Runs a line of printer control or maintenance, as Klipper would: moves, babysteps, the Z offset,
   * levelling, the bed mesh and `SAVE_CONFIG`. False when the line is none of them.
   */
  #runControlLine(command: string, args: Record<string, string>, params: string[]): boolean {
    const toolhead = this.#objects.toolhead as {
      position: number[];
      axis_minimum: number[];
      axis_maximum: number[];
    };
    switch (command) {
      case 'M106':
      case 'M107': {
        if (this.#objects.fan === undefined)
          throw new RpcError(400, `Unknown command:"${command}"`);
        const given = params.find((word) => word.toUpperCase().startsWith('S'));
        const speed = command === 'M107' ? 0 : Number(given?.slice(1) ?? 255) / 255;
        this.#applyStatus({ fan: { speed: Math.round(speed * 1000) / 1000 } });
        return true;
      }
      case 'SET_FAN_SPEED': {
        const name = `fan_generic ${args.FAN ?? ''}`;
        if (this.#objects[name] === undefined) {
          throw new RpcError(400, `Unknown fan: ${args.FAN}`);
        }
        this.#applyStatus({ [name]: { speed: Number(args.SPEED) } });
        return true;
      }
      case 'FORCE_MOVE': {
        const settings = (this.#objects.configfile as { settings: Record<string, unknown> })
          .settings;
        const section = settings.force_move as { enable_force_move?: boolean } | undefined;
        // `klippy/extras/force_move.py` registers the command only when it is enabled, and
        // `klippy/gcode.py` answers an unknown command on the console alone: the script succeeds.
        if (section?.enable_force_move !== true) {
          throw new RpcError(400, 'Unknown command:"FORCE_MOVE"');
        }
        const line = [command, ...params].join(' ');
        const number = (key: string): number => {
          const value = args[key];
          if (value === undefined) throw new RpcError(400, `Error on '${line}': missing ${key}`);
          if (value === '' || !Number.isFinite(Number(value))) {
            throw new RpcError(400, `Error on '${line}': unable to parse ${value}`);
          }
          return Number(value);
        };
        const stepper = args.STEPPER;
        if (stepper === undefined) {
          throw new RpcError(400, `Error on '${line}': missing STEPPER`);
        }
        const steppers = [...this.#steppers, 'extruder'];
        if (!steppers.includes(stepper)) {
          const options = steppers
            .sort()
            .map((name) => `'${name}'`)
            .join(', ');
          throw new RpcError(
            400,
            `The value '${stepper}' is not valid for STEPPER. Options: ${options}`,
          );
        }
        const distance = number('DISTANCE');
        if (!(number('VELOCITY') > 0)) {
          throw new RpcError(400, `Error on '${line}': VELOCITY must be above 0.0`);
        }
        this.forcedMm[stepper] =
          Math.round(((this.forcedMm[stepper] ?? 0) + distance) * 1000) / 1000;
        const enabled = (this.#objects.stepper_enable?.steppers ?? {}) as Record<string, boolean>;
        this.#applyStatus({ stepper_enable: { steppers: { ...enabled, [stepper]: true } } });
        return true;
      }
      case 'M84':
        this.#applyStatus({
          toolhead: { homed_axes: '' },
          stepper_enable: steppersEnabled(false, this.#steppers),
        });
        return true;
      case 'G90':
      case 'G91':
        this.#relativeMoves = command === 'G91';
        return true;
      case 'M82':
      case 'M83':
        return true;
      case 'SAVE_GCODE_STATE':
        this.#savedGcodeStates.set(args.NAME ?? 'default', this.#relativeMoves);
        return true;
      case 'RESTORE_GCODE_STATE': {
        const saved = this.#savedGcodeStates.get(args.NAME ?? 'default');
        if (saved === undefined) throw new RpcError(400, `Unknown g-code state: ${args.NAME}`);
        this.#relativeMoves = saved;
        return true;
      }
      case 'G1': {
        const position = [...toolhead.position];
        const moves = Object.fromEntries(
          params.map((word) => [word.slice(0, 1).toUpperCase(), word.slice(1)]),
        );
        for (const [index, axis] of ['X', 'Y', 'Z'].entries()) {
          const value = moves[axis];
          if (value === undefined) continue;
          this.#requireHomed(axis);
          const target = this.#relativeMoves
            ? (position[index] ?? 0) + Number(value)
            : Number(value);
          const min = toolhead.axis_minimum[index] ?? 0;
          const max = toolhead.axis_maximum[index] ?? 0;
          if (target < min || target > max) {
            throw new RpcError(400, `Move out of range: ${target.toFixed(3)} [${axis}]`);
          }
          position[index] = Math.round(target * 1000) / 1000;
        }
        if (moves.E !== undefined) this.#extrude(Number(moves.E));
        this.#applyStatus({ toolhead: { position } });
        return true;
      }
      case 'SET_GCODE_OFFSET': {
        const origin = [...((this.#objects.gcode_move?.homing_origin as number[]) ?? [0, 0, 0, 0])];
        if (args.Z_ADJUST !== undefined) origin[2] = (origin[2] ?? 0) + Number(args.Z_ADJUST);
        if (args.Z !== undefined) origin[2] = Number(args.Z);
        origin[2] = Math.round((origin[2] ?? 0) * 1000) / 1000;
        this.#applyStatus({ gcode_move: { homing_origin: origin } });
        return true;
      }
      case 'Z_OFFSET_APPLY_PROBE':
      case 'Z_OFFSET_APPLY_ENDSTOP': {
        if (command === 'Z_OFFSET_APPLY_PROBE' && this.#objects.probe === undefined) {
          throw new RpcError(400, `Unknown command:"${command}"`);
        }
        this.setSavePending(true);
        return true;
      }
      case 'SAVE_CONFIG':
        this.#saved = {
          autosave: new Set(this.#autosave),
          profiles: structuredClone(
            (this.#objects.bed_mesh?.profiles as Record<string, unknown> | undefined) ?? {},
          ),
        };
        this.#applyStatus({ gcode_move: { homing_origin: [0, 0, 0, 0] } });
        this.#beginRestart(false);
        return true;
      case 'Z_TILT_ADJUST':
      case 'QUAD_GANTRY_LEVEL': {
        const object = command === 'Z_TILT_ADJUST' ? 'z_tilt' : 'quad_gantry_level';
        if (this.#objects[object] === undefined) {
          throw new RpcError(400, `Unknown command:"${command}"`);
        }
        this.#requireHomed('XYZ');
        this.#applyStatus({ [object]: { applied: true } });
        return true;
      }
      case 'BED_MESH_CALIBRATE': {
        if (this.#objects.bed_mesh === undefined) {
          throw new RpcError(400, `Unknown command:"${command}"`);
        }
        this.#requireHomed('XYZ');
        const failure = this.#probeFailure;
        this.#probeFailure = null;
        if (failure !== null) throw new RpcError(400, failure);
        const mesh =
          this.#nextProbe ??
          DEFAULT_MESH.map((row) => row.map((value) => Math.round(value * 900) / 1000));
        this.#nextProbe = null;
        // An adaptive mesh over the objects of a print is saved into no profile: Klipper's
        // `BedMeshCalibrate.set_adaptive_mesh` (klippy/extras/bed_mesh.py) drops the profile name,
        // the mesh is named after itself and nothing is written for SAVE_CONFIG.
        const objects = (this.#objects.exclude_object?.objects as unknown[] | undefined) ?? [];
        if (args.ADAPTIVE === '1' && this.#objects.exclude_object === undefined) {
          this.emitConsole('// Exclude objects not enabled. Using full mesh...');
        }
        if (args.ADAPTIVE === '1' && objects.length > 0) {
          this.#updateBedMesh({
            profile_name: `adaptive-${(this.#adaptiveMeshes++).toString(16).toUpperCase()}`,
            probed_matrix: mesh,
            mesh_matrix: interpolate(mesh),
          });
          return true;
        }
        // Without PROFILE, Klipper stores the mesh as `default`, over the user's profile.
        const name = args.PROFILE ?? 'default';
        const params = meshParams(mesh, MESH_MIN, MESH_MAX);
        const profiles = {
          ...(this.#bedMesh().profiles as Record<string, unknown>),
          [name]: { points: structuredClone(mesh), mesh_params: params },
        };
        this.#updateBedMesh({
          profile_name: name,
          probed_matrix: mesh,
          mesh_matrix: interpolate(mesh),
          profiles,
        });
        this.#configSet(`bed_mesh ${name}`, {
          version: '1',
          points: mesh.map((row) => row.map((z) => z.toFixed(6)).join(', ')).join('\n'),
          ...Object.fromEntries(Object.entries(params).map(([key, value]) => [key, String(value)])),
        });
        this.emitConsole(
          `// Bed Mesh state has been saved to profile [${name}]\n// for the current session.  The SAVE_CONFIG command will\n// update the printer config file and restart the printer.`,
        );
        return true;
      }
      case 'BED_MESH_PROFILE': {
        const profiles = { ...(this.#bedMesh().profiles as Record<string, unknown>) };
        if (args.REMOVE !== undefined) {
          if (profiles[args.REMOVE] === undefined) {
            this.emitConsole(`// No profile named [${args.REMOVE}] to remove`);
            return true;
          }
          delete profiles[args.REMOVE];
          this.#updateBedMesh({ profiles });
          this.#configRemove(`bed_mesh ${args.REMOVE}`);
          return true;
        }
        if (args.LOAD !== undefined) {
          if (profiles[args.LOAD] === undefined) {
            throw new RpcError(400, `bed_mesh: Unknown profile [${args.LOAD}]`);
          }
          this.loadProfile(args.LOAD);
          return true;
        }
        throw new RpcError(400, 'bed_mesh: the simulator knows only REMOVE and LOAD');
      }
      case 'BED_MESH_CLEAR':
        this.clearBedMesh();
        return true;
      default:
        return false;
    }
  }

  #spoolmanCall(method: string, params: Record<string, unknown>): unknown {
    const spoolman = this.#spoolman;
    if (spoolman === null) throw new RpcError(-32601, `Method not found: ${method}`);
    if (this.#spoolmanDown) throw new RpcError(503, 'Spoolman is not reachable');
    switch (method) {
      case 'server.spoolman.get_spool_id':
        return { spool_id: spoolman.activeId };
      case 'server.spoolman.post_spool_id': {
        if (!('spool_id' in params)) {
          // Moonraker clears the active spool when no id is given.
          this.setActiveSpool(null);
          return { spool_id: null };
        }
        const id = params.spool_id;
        if (typeof id !== 'number' || !spoolman.spools.has(id)) {
          throw new RpcError(404, `No spool ${String(id)}`);
        }
        this.setActiveSpool(id);
        return { spool_id: id };
      }
      default: {
        if (params.request_method !== 'GET') {
          throw new RpcError(400, 'The simulated Spoolman answers only GET');
        }
        // Version 1, Moonraker's default, passes Spoolman's answer and errors on as they are;
        // version 2 wraps both in `{ response, error }`.
        const v2 = params.use_v2_response === true;
        const answer = (response: unknown) => (v2 ? { response, error: null } : response);
        const path = String(params.path);
        const query =
          params.query === undefined || params.query === null ? '' : String(params.query);
        const one = /^\/v1\/spool\/(\d+)$/.exec(path);
        if (one !== null && query === '') {
          const spool = spoolman.spools.get(Number(one[1]));
          if (spool !== undefined) return answer(spoolmanSpool(spool));
          const message = `No spool with ID ${one[1]} found.`;
          if (v2) return { response: null, error: { status_code: 404, message } };
          throw new RpcError(404, message);
        }
        const list = /^filament\.id=(\d+)&allow_archived=(true|false)$/.exec(query);
        if (path !== '/v1/spool' || list === null) {
          throw new RpcError(
            400,
            'The simulated Spoolman answers GET /v1/spool/<id> and GET /v1/spool with the query filament.id=<id>&allow_archived=<bool>',
          );
        }
        const spools = [...spoolman.spools.values()].filter(
          (spool) =>
            (spool.filamentId ?? 1) === Number(list[1]) &&
            (list[2] === 'true' || spool.archived !== true),
        );
        return answer(spools.map(spoolmanSpool));
      }
    }
  }

  #moonrakerStats(): Record<string, unknown> {
    return {
      time: this.#host.bootedAtS + UPTIME_S,
      cpu_usage: 1.5,
      memory: 42000,
      mem_units: 'kB',
    };
  }

  #cpuUsage(): Record<string, number> {
    const usage = this.#host.cpuUsage;
    return { cpu: usage, cpu0: usage, cpu1: usage, cpu2: usage, cpu3: usage };
  }

  /**
   * Moonraker's file download: `GET /server/files/config/{path}` with the API key, if one is set; and
   * the camera, which a web server next to Moonraker serves without a key; and the one write over
   * HTTP, `POST /server/files/upload`.
   */
  #serveHttp(req: IncomingMessage, res: ServerResponse): void {
    const url = new URL(req.url ?? '/', 'http://sim');
    this.httpRequests.push(`${req.method} ${url.pathname}`);
    if (req.method === 'GET' && url.pathname === '/webcam/') {
      this.#serveCamera(url.searchParams.get('action'), res);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/server/files/upload') {
      if (this.#apiKey !== null && req.headers['x-api-key'] !== this.#apiKey) {
        res.writeHead(401).end();
        return;
      }
      void this.files.serveUpload(req, res);
      return;
    }
    const gcodes = '/server/files/gcodes/';
    if (req.method === 'GET' && url.pathname.startsWith(gcodes)) {
      if (this.#apiKey !== null && req.headers['x-api-key'] !== this.#apiKey) {
        res.writeHead(401).end();
        return;
      }
      void this.files.serveDownload(decodeURIComponent(url.pathname.slice(gcodes.length)), res);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/server/files/logs/klippy.log') {
      if (this.#apiKey !== null && req.headers['x-api-key'] !== this.#apiKey) {
        res.writeHead(401).end();
        return;
      }
      this.#serveLog(req.headers.range, res);
      return;
    }
    const prefix = '/server/files/config/';
    if (req.method !== 'GET' || !url.pathname.startsWith(prefix)) {
      res.writeHead(404).end();
      return;
    }
    if (this.#apiKey !== null && req.headers['x-api-key'] !== this.#apiKey) {
      res.writeHead(401).end();
      return;
    }
    const path = decodeURIComponent(url.pathname.slice(prefix.length));
    if (this.#failingConfigFiles.has(path)) {
      res.writeHead(503).end();
      return;
    }
    const content = this.#grownConfigFiles.get(path) ?? this.#configFiles.get(path);
    if (content === undefined) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    if (this.#stallingConfigFiles.has(path)) res.write(content.slice(0, 1));
    else res.end(content);
  }

  #serveLog(range: string | undefined, res: ServerResponse): void {
    if (range !== undefined) this.logRanges.push(range);
    if (this.#log === null) {
      res.writeHead(404).end();
      return;
    }
    const { content, ranges } = this.#log;
    const last = Number(range?.match(/^bytes=-(\d+)$/)?.[1] ?? content.length);
    const isPart = ranges && last < content.length;
    res.writeHead(isPart ? 206 : 200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(isPart ? content.subarray(-last) : content);
  }

  /** A snapshot is one frame; the stream sends the frames in a loop until the client leaves. */
  #serveCamera(action: string | null, res: ServerResponse): void {
    if (action === 'snapshot') {
      const frame = CAMERA_FRAMES[0] as Buffer;
      res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'no-store' }).end(frame);
      return;
    }
    if (action !== 'stream') {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      'content-type': `multipart/x-mixed-replace; boundary=${CAMERA_BOUNDARY}`,
      'cache-control': 'no-store',
    });
    this.#streams.add(res);
    let index = 0;
    const send = () => {
      const frame = CAMERA_FRAMES[index % CAMERA_FRAMES.length] as Buffer;
      index += 1;
      res.write(
        `--${CAMERA_BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n`,
      );
      res.write(frame);
      res.write('\r\n');
    };
    send();
    const timer = setInterval(send, CAMERA_FRAME_MS);
    res.on('close', () => {
      clearInterval(timer);
      this.#streams.delete(res);
    });
  }

  #throttledState(): { bits: number; flags: string[] } {
    const bits = this.#host.throttledBits;
    return {
      bits,
      flags: THROTTLE_FLAGS.filter(([bit]) => Math.floor(bits / 2 ** bit) % 2 === 1).map(
        ([, flag]) => flag,
      ),
    };
  }

  #temperatureStoreReply(): Record<string, Record<string, unknown[]>> {
    if (this.#temperatureStore === null) throw new RpcError(404, 'No temperature data');
    if (this.#temperatureStore !== undefined) return this.#temperatureStore;
    if (Object.keys(this.#samples).length > 0) return structuredClone(this.#samples);
    const store: Record<string, Record<string, unknown[]>> = {};
    for (const [name, fields] of Object.entries(this.#objects)) {
      if (typeof fields.temperature !== 'number') continue;
      const heater = 'target' in fields && 'power' in fields;
      store[name] = heater
        ? { temperatures: [fields.temperature], targets: [fields.target], powers: [fields.power] }
        : { temperatures: [fields.temperature] };
    }
    return store;
  }

  #subscriptionParam(params: Record<string, unknown>): Subscription {
    return (params.objects ?? {}) as Subscription;
  }

  #broadcast(method: string, params: unknown[]): void {
    for (const connection of this.#connections) {
      if (connection.identified || this.#apiKey === null)
        this.#send(connection, { method, params });
    }
  }

  #send(connection: Connection, message: Record<string, unknown>): void {
    connection.socket.send(JSON.stringify({ jsonrpc: '2.0', ...message }));
  }
}
