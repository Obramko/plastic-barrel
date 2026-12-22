import type {
  AxisLimits,
  BedMeshReading,
  BedPoint,
  Camera,
  Capability,
  ConnectionState,
  DriverFault,
  DriverReading,
  FarmWebcam,
  FilamentSensorReading,
  GcodeEntry,
  GcodeFolderFile,
  HeaterReading,
  HostHealth,
  HostInfo,
  HostNetworkInterface,
  JobState,
  KlippyState,
  PauseCause,
  PrinterFile,
  PrinterSnapshot,
  PrintObject,
  PrintObjects,
  ScrewResult,
  ScrewsTiltConfig,
  ScrewThread,
  SensorReading,
  SeriesKind,
  SpoolIdentity,
  SpoolmanSpool,
  SpoolReading,
  TemperatureSeries,
  ThrottleFlag,
} from '@plastic-barrel/core';
import { feedKeyOf, multiColourOf, RUNOUT_MACRO, SCREW_THREADS } from '@plastic-barrel/core';

/** Klipper printer objects as Moonraker reports them: object name → field → value. */
export type ObjectState = Record<string, Record<string, unknown>>;

export interface SnapshotMeta {
  connection: ConnectionState;
  klippy: KlippyState | null;
  stateMessage: string | null;
  /** `max_power` per heater object from the printer config; missing means unknown. */
  heaterMaxPower: Record<string, number>;
  /** What each temperature sensor measures, from the config; missing means `other`. */
  sensorKinds: Record<string, SensorReading['kind']>;
  estimatedTotalS: number | null;
  /** From the file's metadata: whether it has a thumbnail, keyed by the file's time. */
  thumbnail?: { modifiedS: number } | null;
  /** From `machine.proc_stats` and its notifications; null when Moonraker did not say. */
  host: HostHealth | null;
  /** `server.info` warnings. */
  softwareWarnings: string[];
  /** Filament sensors that ran out during the current job, from `ranOutSensors`. */
  ranOut: ReadonlySet<string>;
}

/** Status updates carry only changed fields, so they are merged field by field. */
export function mergeStatus(state: ObjectState, update: ObjectState): ObjectState {
  const merged: ObjectState = { ...state };
  for (const [name, fields] of Object.entries(update)) {
    merged[name] = { ...(state[name] ?? {}), ...fields };
  }
  return merged;
}

export const JOB_STATES: ReadonlySet<string> = new Set([
  'standby',
  'printing',
  'paused',
  'complete',
  'cancelled',
  'error',
]);

/** A printer's own words as they came; Klipper says nothing with an empty string or null. */
function said(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function jobFile(status: ObjectState): unknown {
  return status.print_stats?.filename;
}

/** Klipper's print time without pauses: it stands still while paused and starts at 0 for each print. */
function printTime(status: ObjectState): number | null {
  return num(status.print_stats?.print_duration);
}

/**
 * Why a paused job stopped, from the sensors that ran out: `jam` when only motion sensors did, as
 * they feel the filament stop, not whether it is there; `runout` when a switch sensor did too.
 */
function pauseCauseOf(status: ObjectState, ranOut: ReadonlySet<string>): PauseCause | null {
  if (ranOut.size === 0) return null;
  const motionOnly = [...ranOut].every(
    (name) => status[`filament_motion_sensor ${name}`] !== undefined,
  );
  return motionOnly ? 'jam' : 'runout';
}

/** The filament sensors in a status that report no filament, and whether each is switched on. */
function filamentReadings(status: ObjectState): Map<string, { on: boolean; empty: boolean }> {
  const readings = new Map<string, { on: boolean; empty: boolean }>();
  for (const [id, fields] of Object.entries(status)) {
    const name = filamentSensorName(id);
    if (name === null || typeof fields.filament_detected !== 'boolean') continue;
    readings.set(name, { on: fields.enabled !== false, empty: !fields.filament_detected });
  }
  return readings;
}

/**
 * The filament sensors that ran out during the current job, after one status change (spec 4.5.10).
 * A sensor ran out when it reports no filament during a job while it was switched on in this update
 * or the one before, so a PAUSE macro that turns it off in the same update still counts. The marks
 * stay while the job is paused, whatever the sensor reads. While the print runs only the sensors that
 * read empty now stay marked, so a sensor that saw filament again as the print ran on is forgotten.
 * Every mark goes when the job ends or another print starts. After a reconnect the status before can
 * be old, so the print time tells a resume or a new print of the same file that happened in between.
 */
export function ranOutSensors(
  ranOut: ReadonlySet<string>,
  before: ObjectState,
  after: ObjectState,
): Set<string> {
  const state = after.print_stats?.state;
  if (state !== 'printing' && state !== 'paused') return new Set();
  const timeBefore = printTime(before);
  const timeAfter = printTime(after);
  const sameJob =
    jobFile(before) === jobFile(after) &&
    !(timeBefore !== null && timeAfter !== null && timeAfter < timeBefore);
  const ranOnSincePause =
    before.print_stats?.state === 'paused' &&
    timeBefore !== null &&
    timeAfter !== null &&
    timeAfter > timeBefore;
  const marks = new Set(state === 'paused' && sameJob && !ranOnSincePause ? ranOut : []);
  // A state from another print says nothing about this one's sensors.
  const earlier = sameJob ? filamentReadings(before) : new Map();
  for (const [name, reading] of filamentReadings(after)) {
    if (reading.empty && (reading.on || earlier.get(name)?.on === true)) marks.add(name);
  }
  return marks;
}

/**
 * The length the farm's runout macro still prints on before it pauses (F213 design 4.4), from its
 * `start_mm` (the filament used at the runout, or below 0 when it does not count) and `extra_mm`.
 */
function runoutLeft(status: ObjectState, state: string): number | null {
  if (state !== 'printing' && state !== 'paused') return null;
  const macro = status[`gcode_macro ${RUNOUT_MACRO}`];
  const start = num(macro?.start_mm);
  const extra = num(macro?.extra_mm);
  const used = num(status.print_stats?.filament_used);
  if (start === null || start < 0 || extra === null || extra <= 0 || used === null) return null;
  const real = used * (num(status.gcode_move?.extrude_factor) ?? 1);
  return Math.max(0, extra - (real - start));
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Bed heaters include extra bed zones defined as `heater_generic heater_bed*` (spec 4.10.2). */
export function heaterKind(objectName: string): HeaterReading['kind'] | null {
  if (objectName === 'heater_bed' || objectName.startsWith('heater_generic heater_bed')) {
    return 'bed';
  }
  if (/^extruder\d*$/.test(objectName)) {
    return 'extruder';
  }
  if (objectName.startsWith('heater_generic ')) {
    return 'other';
  }
  return null;
}

/** Temperature sensors that are not heaters: `temperature_sensor` and `temperature_fan` objects. */
export function isTemperatureSensor(objectName: string): boolean {
  return objectName.startsWith('temperature_sensor ') || objectName.startsWith('temperature_fan ');
}

const SENSOR_TYPES: Record<string, SensorReading['kind']> = {
  temperature_mcu: 'mcu',
  temperature_host: 'host',
};

/**
 * What each temperature sensor measures, from its `sensor_type` in the config settings (whose
 * section names are lower case): the MCU, the host or something else.
 */
export function sensorKinds(
  objects: string[],
  settings: Record<string, unknown>,
): Record<string, SensorReading['kind']> {
  const kinds: Record<string, SensorReading['kind']> = {};
  for (const name of objects) {
    if (!isTemperatureSensor(name)) continue;
    const section = settings[name.toLowerCase()];
    const type =
      typeof section === 'object' && section !== null
        ? (section as Record<string, unknown>).sensor_type
        : undefined;
    kinds[name] = (typeof type === 'string' ? SENSOR_TYPES[type] : undefined) ?? 'other';
  }
  return kinds;
}

/**
 * Filament sensors, `filament_switch_sensor <name>` and `filament_motion_sensor <name>`; the result
 * is the sensor's name.
 */
export function filamentSensorName(objectName: string): string | null {
  return /^filament_(?:switch|motion)_sensor (.+)$/.exec(objectName)?.[1] ?? null;
}

/** TMC stepper drivers, such as `tmc2209 stepper_x`; the result is the stepper's name. */
export function driverStepper(objectName: string): string | null {
  return /^tmc\w+ (.+)$/.exec(objectName)?.[1] ?? null;
}

/** `drv_status` holds only the flags that are set (Klipper drops zero fields). */
const DRIVER_FLAGS: Array<[string, DriverFault]> = [
  ['otpw', 'overheating'],
  ['ot', 'overheated'],
  ['s2ga', 'short_circuit'],
  ['s2gb', 'short_circuit'],
  ['s2vsa', 'short_circuit'],
  ['s2vsb', 'short_circuit'],
];

function driverFaults(status: unknown): DriverFault[] {
  if (typeof status !== 'object' || status === null) return [];
  const flags = status as Record<string, unknown>;
  const faults: DriverFault[] = [];
  for (const [flag, fault] of DRIVER_FLAGS) {
    if (typeof flags[flag] === 'number' && flags[flag] !== 0 && !faults.includes(fault)) {
      faults.push(fault);
    }
  }
  return faults;
}

/** Bits of a Raspberry Pi's throttled state: 0-3 in force now, 16-19 since the host started. */
const THROTTLE_BITS: Array<[number, ThrottleFlag]> = [
  [0, 'under_voltage'],
  [1, 'frequency_capped'],
  [2, 'throttled'],
  [3, 'temperature_limited'],
];

/**
 * When the host started, in Unix seconds of its own clock: the time of Moonraker's latest sample
 * (`moonraker_stats[].time`) less `system_uptime`. Null when either is missing.
 */
function bootedAtS(fields: Record<string, unknown>): number | null {
  const samples = fields.moonraker_stats;
  const latest = Array.isArray(samples) ? samples.at(-1) : undefined;
  const time =
    typeof latest === 'object' && latest !== null
      ? num((latest as Record<string, unknown>).time)
      : null;
  const uptime = num(fields.system_uptime);
  return time === null || uptime === null ? null : Math.round(time - uptime);
}

/**
 * The host from `machine.proc_stats` (`cpu_temp`, `throttled_state.bits`, the start time); null for
 * nonsense.
 */
export function hostFrom(stats: unknown): HostHealth | null {
  if (typeof stats !== 'object' || stats === null) return null;
  const fields = stats as Record<string, unknown>;
  const cpu = num(fields.cpu_temp);
  const state = fields.throttled_state;
  const bits =
    typeof state === 'object' && state !== null
      ? (num((state as Record<string, unknown>).bits) ?? 0)
      : 0;
  return {
    cpuTemperature: cpu === null ? null : Math.round(cpu * 10) / 10,
    ...throttleFlags(bits),
    bootedAtS: bootedAtS(fields),
  };
}

/** The throttle flags in a throttled state's `bits`. */
export function throttleFlags(bits: number): Pick<HostHealth, 'throttled' | 'throttledSinceBoot'> {
  const set = (bit: number) => Math.floor(bits / 2 ** bit) % 2 === 1;
  return {
    throttled: THROTTLE_BITS.filter(([bit]) => set(bit)).map(([, flag]) => flag),
    throttledSinceBoot: THROTTLE_BITS.filter(([bit]) => set(bit) || set(bit + 16)).map(
      ([, flag]) => flag,
    ),
  };
}

function normalisedPower(raw: number | null, maxPower: number | null): number | null {
  if (raw === null) return null;
  return maxPower !== null && maxPower > 0 ? raw / maxPower : raw;
}

/** The tool `toolhead.extruder` names: `extruder` is 0, `extruder1` is 1; null when it says none. */
function activeToolFrom(toolhead: Record<string, unknown> | undefined): number | null {
  const name = toolhead?.extruder;
  if (typeof name !== 'string') return null;
  const number = /^extruder(\d*)$/.exec(name)?.[1];
  return number === undefined ? null : Number(number || 0);
}

/** X and Y of `toolhead.axis_minimum` and `axis_maximum`, coordinates that start x, y, z. */
function axisLimitsFrom(toolhead: Record<string, unknown> | undefined): AxisLimits | null {
  const lowest = numbers(toolhead?.axis_minimum);
  const highest = numbers(toolhead?.axis_maximum);
  const [minX = null, minY = null] = lowest ?? [];
  const [maxX = null, maxY = null] = highest ?? [];
  if (minX === null || minY === null || maxX === null || maxY === null) return null;
  return minX < maxX && minY < maxY ? { minX, minY, maxX, maxY } : null;
}

/** Whether any stepper in Klipper's `steppers` map is enabled; null when it is no such map. */
function steppersEnabledIn(steppers: unknown): boolean | null {
  if (typeof steppers !== 'object' || steppers === null || Array.isArray(steppers)) return null;
  return Object.values(steppers).some((enabled) => enabled === true);
}

/** The names in Klipper's `excluded_objects` list; null when it is no list of names. */
function namesIn(names: unknown): string[] | null {
  if (!Array.isArray(names)) return null;
  return names.filter((name): name is string => typeof name === 'string');
}

export function toSnapshot(status: ObjectState, meta: SnapshotMeta): PrinterSnapshot {
  const printStats = status.print_stats ?? {};
  const rawState = String(printStats.state ?? 'standby');
  const filename =
    typeof printStats.filename === 'string' && printStats.filename !== ''
      ? printStats.filename
      : null;
  const progress = num(status.virtual_sdcard?.progress) ?? num(status.display_status?.progress);

  const heaters: HeaterReading[] = [];
  for (const [id, fields] of Object.entries(status)) {
    const kind = heaterKind(id);
    if (kind === null) continue;
    const maxPower = meta.heaterMaxPower[id] ?? null;
    heaters.push({
      id,
      kind,
      temperature: num(fields.temperature) ?? 0,
      target: num(fields.target) ?? 0,
      power: normalisedPower(num(fields.power), maxPower),
      maxPower,
    });
  }

  const drivers: DriverReading[] = [];
  for (const [name, fields] of Object.entries(status)) {
    const stepper = driverStepper(name);
    if (stepper === null) continue;
    drivers.push({
      id: stepper,
      temperature: num(fields.temperature),
      faults: driverFaults(fields.drv_status),
    });
  }

  const sensors: SensorReading[] = [];
  for (const [id, fields] of Object.entries(status)) {
    const temperature = num(fields.temperature);
    if (!isTemperatureSensor(id) || temperature === null) continue;
    sensors.push({ id, kind: meta.sensorKinds[id] ?? 'other', temperature });
  }

  const filamentSensors: FilamentSensorReading[] = [];
  for (const [id, fields] of Object.entries(status)) {
    const name = filamentSensorName(id);
    if (name === null || typeof fields.filament_detected !== 'boolean') continue;
    filamentSensors.push({
      name,
      kind: id.startsWith('filament_motion_sensor ') ? 'motion' : 'switch',
      enabled: fields.enabled !== false,
      filamentDetected: fields.filament_detected,
    });
  }

  return {
    connection: meta.connection,
    klippy: meta.klippy,
    stateMessage: meta.stateMessage,
    displayMessage: said(status.display_status?.message),
    job: {
      state: (JOB_STATES.has(rawState) ? rawState : 'standby') as JobState,
      filename,
      progress,
      printDurationS: num(printStats.print_duration),
      estimatedTotalS: meta.estimatedTotalS,
      pauseCause: rawState === 'paused' ? pauseCauseOf(status, meta.ranOut) : null,
      ...(rawState === 'paused' && meta.ranOut.size > 0 ? { ranOut: [...meta.ranOut] } : {}),
      message: said(printStats.message),
      excludedObjects: namesIn(status.exclude_object?.excluded_objects),
      filamentUsedMm: num(printStats.filament_used),
      extrudeFactor: num(status.gcode_move?.extrude_factor),
      runoutLeftMm: runoutLeft(status, rawState),
      thumbnail: filename === null ? null : (meta.thumbnail ?? null),
    },
    heaters,
    sensors,
    filamentSensors,
    steppersEnabled: steppersEnabledIn(status.stepper_enable?.steppers),
    // The status outlives a lost connection, and a Klipper that is down may come back with a new config.
    axisLimits:
      meta.connection === 'online' && meta.klippy === 'ready'
        ? axisLimitsFrom(status.toolhead)
        : null,
    activeTool: activeToolFrom(status.toolhead),
    health: { host: meta.host, drivers, softwareWarnings: meta.softwareWarnings },
  };
}

const HEATER_SERIES: Record<HeaterReading['kind'], SeriesKind> = {
  bed: 'bed',
  extruder: 'extruder',
  other: 'heater',
};

const SENSOR_SERIES: Record<SensorReading['kind'], SeriesKind> = {
  mcu: 'mcu',
  host: 'host',
  other: 'sensor',
};

function numbers(value: unknown): Array<number | null> | null {
  return Array.isArray(value) ? value.map(num) : null;
}

/**
 * Series from `server.temperature_store`: per object `temperatures`, and for heaters `targets` and
 * `powers`, one value per second with the newest last. Objects that are neither heaters nor
 * temperature sensors, and malformed entries, are left out.
 */
export function historyFrom(
  store: unknown,
  meta: Pick<SnapshotMeta, 'heaterMaxPower' | 'sensorKinds'>,
): TemperatureSeries[] {
  if (typeof store !== 'object' || store === null) return [];
  const series: TemperatureSeries[] = [];
  for (const [id, raw] of Object.entries(store as Record<string, unknown>)) {
    if (typeof raw !== 'object' || raw === null) continue;
    const fields = raw as Record<string, unknown>;
    const temperatures = numbers(fields.temperatures);
    if (temperatures === null) continue;
    const heater = heaterKind(id);
    if (heater !== null) {
      const maxPower = meta.heaterMaxPower[id] ?? null;
      series.push({
        id,
        kind: HEATER_SERIES[heater],
        temperatures,
        targets: numbers(fields.targets) ?? temperatures.map(() => null),
        powers: (numbers(fields.powers) ?? temperatures.map(() => null)).map((power) =>
          normalisedPower(power, maxPower),
        ),
      });
    } else if (isTemperatureSensor(id)) {
      series.push({
        id,
        kind: SENSOR_SERIES[meta.sensorKinds[id] ?? 'other'],
        temperatures,
        targets: null,
        powers: null,
      });
    }
  }
  return series;
}

/**
 * Capabilities from what the printer exposes: Klipper objects, Moonraker components and config
 * section names (some modules, such as `[respond]`, have no status object).
 */
export function capabilitiesFrom(
  objects: string[],
  components: string[],
  configSections: string[],
): Set<Capability> {
  const capabilities = new Set<Capability>(['status']);
  if (objects.some((name) => heaterKind(name) !== null)) capabilities.add('heater_power');
  if (objects.includes('exclude_object')) capabilities.add('exclude_object');
  if (objects.some((name) => name.startsWith('filament_switch_sensor ')))
    capabilities.add('filament_sensor');
  if (objects.some((name) => name.startsWith('filament_motion_sensor '))) {
    capabilities.add('filament_motion_sensor');
  }
  if (configSections.includes('respond')) capabilities.add('console_respond');
  if (components.includes('webcam')) capabilities.add('webcams');
  if (components.includes('spoolman')) capabilities.add('spoolman');
  if (components.includes('history')) capabilities.add('job_history');
  if (objects.includes('bed_mesh')) capabilities.add('bed_mesh');
  if (objects.some(isBedProbe)) capabilities.add('bed_probe');
  if (objects.includes('screws_tilt_adjust') || configSections.includes('screws_tilt_adjust')) {
    capabilities.add('screws_tilt');
  }
  return capabilities;
}

/** A screw position as Klipper's config settings hold it: `[30, 30]`, or `30, 30` as written. */
function screwPosition(value: unknown): { x: number; y: number } | null {
  const parts = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(',').map((part) => (part.trim() === '' ? Number.NaN : Number(part)))
      : [];
  const [x, y] = parts.map(num);
  return parts.length === 2 && x != null && y != null ? { x, y } : null;
}

/**
 * The longest `initial_duration` of the `[delayed_gcode]` sections in `configfile.settings`: how many
 * seconds after Klipper is ready the last of them runs by itself. 0 without one, null when Klipper
 * told no settings.
 */
export function startupGcodeSecondsFrom(settings: Record<string, unknown>): number | null {
  const sections = Object.entries(settings);
  if (sections.length === 0) return null;
  return sections.reduce((longest, [name, section]) => {
    if (!name.startsWith('delayed_gcode ')) return longest;
    const seconds = fields(section).initial_duration;
    return typeof seconds === 'number' && Number.isFinite(seconds)
      ? Math.max(longest, seconds)
      : longest;
  }, 0);
}

/**
 * The rectangle of `configfile.settings.bed_mesh`, from `mesh_min` to `mesh_max`. Null without the
 * section, on a round bed (`mesh_radius`) and for anything that is no rectangle of numbers.
 */
export function meshAreaFrom(
  section: unknown,
): { min: [number, number]; max: [number, number] } | null {
  const mesh = fields(section);
  const point = (value: unknown): [number, number] | null =>
    Array.isArray(value) &&
    value.length === 2 &&
    value.every((n) => typeof n === 'number' && Number.isFinite(n))
      ? [value[0], value[1]]
      : null;
  const min = point(mesh.mesh_min);
  const max = point(mesh.mesh_max);
  if (mesh.mesh_radius !== undefined || min === null || max === null) return null;
  return min[0] < max[0] && min[1] < max[1] ? { min, max } : null;
}

/**
 * The screws of `configfile.settings.screws_tilt_adjust` in Klipper's order, `screw1` up to the first
 * one missing, and their thread (`CW-M3` unless the section names another). Null without the
 * section, or with fewer than three screws, which Klipper refuses too.
 */
export function screwsTiltConfigFrom(section: unknown): ScrewsTiltConfig | null {
  if (typeof section !== 'object' || section === null) return null;
  const fields = section as Record<string, unknown>;
  const screws: ScrewsTiltConfig['screws'] = [];
  for (let n = 1; fields[`screw${n}`] !== undefined; n++) {
    const position = screwPosition(fields[`screw${n}`]);
    if (position === null) return null;
    screws.push({ id: `screw${n}`, ...position });
  }
  if (screws.length < 3) return null;
  const named = String(fields.screw_thread ?? '').toUpperCase();
  const thread = SCREW_THREADS.find((candidate) => candidate === named) ?? 'CW-M3';
  return { screws, thread: thread as ScrewThread };
}

/**
 * The last measurement Klipper keeps in its `screws_tilt_adjust` object, screw by screw in their
 * order; empty when it holds none. A screw that cannot be read is left out.
 */
export function screwsTiltResultsFrom(status: unknown): ScrewResult[] {
  const results =
    typeof status === 'object' && status !== null
      ? (status as Record<string, unknown>).results
      : undefined;
  if (typeof results !== 'object' || results === null) return [];
  return Object.entries(results as Record<string, unknown>)
    .flatMap(([id, value]): ScrewResult[] => {
      const fields =
        typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
      const z = num(fields.z);
      const sign = fields.sign;
      if (z === null || (sign !== 'CW' && sign !== 'CCW') || typeof fields.adjust !== 'string') {
        return [];
      }
      return [{ id, z, sign, adjust: fields.adjust, base: fields.is_base === true }];
    })
    .sort((a, b) => Number(a.id.replace(/\D/g, '')) - Number(b.id.replace(/\D/g, '')));
}

/**
 * The sections that make a Klipper probe: `probe`, `bltouch`, `smart_effector`, `probe_eddy_current
 * <name>`, `load_cell_probe` (named or not), and the eddy-current probes with their own section
 * (`beacon`, `cartographer`, `scanner`).
 */
function isBedProbe(objectName: string): boolean {
  return (
    objectName === 'probe' ||
    objectName === 'bltouch' ||
    objectName === 'smart_effector' ||
    objectName === 'beacon' ||
    objectName === 'cartographer' ||
    objectName === 'scanner' ||
    objectName.startsWith('probe_eddy_current') ||
    objectName.startsWith('load_cell_probe')
  );
}

function matrixFrom(value: unknown): number[][] | null {
  if (!Array.isArray(value)) return null;
  const rows: number[][] = [];
  for (const row of value) {
    if (!Array.isArray(row) || !row.every((cell) => num(cell) !== null)) return null;
    rows.push(row as number[]);
  }
  return rows;
}

function cornerFrom(value: unknown): [number, number] | null {
  if (!Array.isArray(value) || value.length < 2) return null;
  const x = num(value[0]);
  const y = num(value[1]);
  return x === null || y === null ? null : [x, y];
}

/**
 * A bed mesh reading from Moonraker's `bed_mesh` fields: the probed matrix (empty after
 * `BED_MESH_CLEAR`) and, when given, `mesh_min`, `mesh_max`, `profile_name` and `profiles`. Null when
 * the matrix is not rows of numbers. Other fields that are missing or malformed read as unknown.
 */
export function bedMeshFrom(
  probedMatrix: unknown,
  fields: Record<string, unknown>,
): BedMeshReading | null {
  const matrix = matrixFrom(probedMatrix);
  if (matrix === null) return null;
  const profileName = fields.profile_name;
  return {
    matrix,
    min: cornerFrom(fields.mesh_min),
    max: cornerFrom(fields.mesh_max),
    profileName: typeof profileName === 'string' && profileName !== '' ? profileName : null,
    savedProfiles: savedProfilesFrom(fields.profiles),
  };
}

/** The `profiles` field of `bed_mesh` as each profile's probed matrix; profiles without points are left out. */
export function savedProfilesFrom(profiles: unknown): Record<string, number[][]> {
  const savedProfiles: Record<string, number[][]> = {};
  if (typeof profiles === 'object' && profiles !== null) {
    for (const [name, profile] of Object.entries(profiles)) {
      const points = matrixFrom((profile as { points?: unknown } | null)?.points);
      if (points !== null) savedProfiles[name] = points;
    }
  }
  return savedProfiles;
}

function fields(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/** What `machine.system_info` says once: the CPU, the OS and the addresses of each interface. */
export interface SystemFacts {
  distribution: string | null;
  cpuModel: string | null;
  cores: number | null;
  addresses: Array<{ name: string; addresses: string[] }>;
}

/** Addresses of an interface without link-local ones, IPv4 first. */
function addressesOf(value: unknown): string[] {
  const list = Array.isArray(value) ? value.map(fields) : [];
  const usable = list.filter(
    (entry) => entry.is_link_local !== true && text(entry.address) !== null,
  );
  const family = (entry: Record<string, unknown>) => (entry.family === 'ipv4' ? 0 : 1);
  return usable.sort((a, b) => family(a) - family(b)).map((entry) => text(entry.address) as string);
}

export function systemFrom(answer: unknown): SystemFacts {
  const info = fields(fields(answer).system_info);
  const cpu = fields(info.cpu_info);
  return {
    distribution: text(fields(info.distribution).name),
    cpuModel: text(cpu.model) ?? text(cpu.cpu_desc) ?? text(cpu.processor),
    cores: num(cpu.cpu_count),
    addresses: Object.entries(fields(info.network)).map(([name, iface]) => ({
      name,
      addresses: addressesOf(fields(iface).ip_addresses),
    })),
  };
}

/** What `machine.proc_stats` and `notify_proc_stat_update` say about the moment. */
export interface ProcStats {
  usagePercent: number | null;
  coreUsagePercent: number[];
  memory: HostInfo['memory'];
  traffic: Array<{
    name: string;
    rxBytes: number | null;
    txBytes: number | null;
    bandwidth: number | null;
  }>;
  /** The host's clock at the latest sample, in Unix seconds. */
  hostTimeS: number | null;
}

function percent(value: unknown): number | null {
  const n = num(value);
  return n === null ? null : Math.round(n * 10) / 10;
}

export function procStatsFrom(stats: unknown): ProcStats {
  const all = fields(stats);
  const usage = fields(all.system_cpu_usage);
  const cores = Object.keys(usage)
    .filter((key) => /^cpu\d+$/.test(key))
    .sort((a, b) => Number(a.slice(3)) - Number(b.slice(3)))
    .map((key) => percent(usage[key]))
    .filter((value): value is number => value !== null);
  const memory = fields(all.system_memory);
  const total = num(memory.total);
  const used = num(memory.used);
  const available = num(memory.available);
  const samples = all.moonraker_stats;
  const latest = fields(Array.isArray(samples) ? samples.at(-1) : samples);
  return {
    usagePercent: percent(usage.cpu),
    coreUsagePercent: cores,
    memory:
      total === null || used === null || available === null
        ? null
        : { totalKb: total, usedKb: used, availableKb: available },
    traffic: Object.entries(fields(all.network))
      .filter(([name]) => name !== 'lo')
      .map(([name, iface]) => {
        const entry = fields(iface);
        return {
          name,
          rxBytes: num(entry.rx_bytes),
          txBytes: num(entry.tx_bytes),
          bandwidth: num(entry.bandwidth),
        };
      }),
    hostTimeS: num(latest.time),
  };
}

/** The disk of the print files, from a `server.files.get_directory` answer. */
export function diskFrom(answer: unknown): HostInfo['disk'] {
  const usage = fields(fields(answer).disk_usage);
  const total = num(usage.total);
  const used = num(usage.used);
  const free = num(usage.free);
  return total === null || used === null || free === null
    ? null
    : { totalBytes: total, usedBytes: used, freeBytes: free };
}

export function hostInfoFrom(parts: {
  system: SystemFacts;
  stats: ProcStats;
  disk: HostInfo['disk'];
  hostname: string | null;
  klipperVersion: string | null;
  moonrakerVersion: string | null;
  host: HostHealth | null;
}): HostInfo {
  const { system, stats, host } = parts;
  const network: HostNetworkInterface[] = system.addresses.map(({ name, addresses }) => {
    const traffic = stats.traffic.find((entry) => entry.name === name);
    return {
      name,
      addresses,
      rxBytes: traffic?.rxBytes ?? null,
      txBytes: traffic?.txBytes ?? null,
      bytesPerSecond: traffic?.bandwidth ?? null,
    };
  });
  for (const traffic of stats.traffic) {
    if (network.some((entry) => entry.name === traffic.name)) continue;
    network.push({
      name: traffic.name,
      addresses: [],
      rxBytes: traffic.rxBytes,
      txBytes: traffic.txBytes,
      bytesPerSecond: traffic.bandwidth,
    });
  }
  const bootedAtS = host?.bootedAtS ?? null;
  return {
    hostname: parts.hostname,
    distribution: system.distribution,
    versions: { klipper: parts.klipperVersion, moonraker: parts.moonrakerVersion },
    cpu: {
      model: system.cpuModel,
      cores: system.cores,
      usagePercent: stats.usagePercent,
      coreUsagePercent: stats.coreUsagePercent,
      temperature: host?.cpuTemperature ?? null,
    },
    memory: stats.memory,
    disk: parts.disk,
    network,
    uptimeS:
      stats.hostTimeS === null || bootedAtS === null
        ? null
        : Math.max(0, Math.round(stats.hostTimeS - bootedAtS)),
  };
}

/** The files of a `server.files.list` answer, by path; malformed entries are left out. */
export function configFilesFrom(answer: unknown): PrinterFile[] {
  if (!Array.isArray(answer)) return [];
  const files: PrinterFile[] = [];
  for (const entry of answer.map(fields)) {
    const path = text(entry.path);
    const size = num(entry.size);
    const modified = num(entry.modified);
    if (path === null || size === null || modified === null) continue;
    files.push({ path, sizeBytes: size, modifiedAt: new Date(Math.round(modified * 1000)) });
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

/** The files of one folder from `server.files.get_directory`, the paths relative to `gcodes`. */
export function gcodeEntriesFrom(answer: unknown, dir: string): GcodeEntry[] {
  const listed = fields(answer).files;
  if (!Array.isArray(listed)) return [];
  const prefix = dir === '' ? '' : `${dir}/`;
  const entries: GcodeEntry[] = [];
  for (const entry of listed.map(fields)) {
    const name = text(entry.filename);
    const size = num(entry.size);
    const modified = num(entry.modified);
    if (name === null || size === null || modified === null) continue;
    entries.push({
      path: `${prefix}${name}`,
      sizeBytes: size,
      modifiedAt: new Date(Math.round(modified * 1000)),
    });
  }
  return entries.sort((a, b) => a.path.localeCompare(b.path));
}

/** The file an upload or a move answers with; null when the answer does not describe it. */
export function answeredGcodeEntry(answer: unknown): GcodeEntry | null {
  const item = fields(fields(answer).item);
  const path = text(item.path);
  const size = num(item.size);
  const modified = num(item.modified);
  if (path === null || size === null || modified === null) return null;
  return { path, sizeBytes: size, modifiedAt: new Date(Math.round(modified * 1000)) };
}

/**
 * Whether a file's metadata lists a thumbnail, with the file's time to tell one file from the next
 * under the same name; null without thumbnails or without a time.
 */
export function thumbnailOf(metadata: Record<string, unknown>): { modifiedS: number } | null {
  const pictures = metadata.thumbnails;
  const modified = num(metadata.modified);
  if (!Array.isArray(pictures) || modified === null) return null;
  const any = pictures.some((thumbnail) => text(fields(thumbnail).relative_path) !== null);
  return any ? { modifiedS: modified } : null;
}

/** The largest thumbnail of a file, as a path under `gcodes`; Moonraker gives it from the file's folder. */
function largestThumbnail(thumbnails: unknown, dir: string): string | null {
  if (!Array.isArray(thumbnails)) return null;
  const sized = thumbnails
    .map(fields)
    .filter((thumbnail) => text(thumbnail.relative_path) !== null)
    .sort((a, b) => (num(b.width) ?? 0) - (num(a.width) ?? 0));
  const path = sized[0] === undefined ? null : text(sized[0].relative_path);
  if (path === null) return null;
  return dir === '' ? path : `${dir}/${path}`;
}

/** One folder from `server.files.get_directory` with `extended`; hidden folders stay hidden. */
export function gcodeFolderFrom(
  answer: unknown,
  dir: string,
): { folders: string[]; files: GcodeFolderFile[] } {
  const { dirs, files: listed } = fields(answer);
  const details = new Map(
    (Array.isArray(listed) ? listed : []).map(fields).map((file) => [file.filename, file]),
  );
  const prefix = dir === '' ? '' : `${dir}/`;
  return {
    folders: (Array.isArray(dirs) ? dirs : [])
      .map((entry) => text(fields(entry).dirname))
      .filter((name): name is string => name !== null && !name.startsWith('.'))
      .sort((a, b) => a.localeCompare(b)),
    files: gcodeEntriesFrom(answer, dir).map((entry) => {
      const file = details.get(entry.path.slice(prefix.length)) ?? {};
      return {
        ...entry,
        estimatedTimeS: num(file.estimated_time),
        slicer: text(file.slicer),
        nozzleMm: num(file.nozzle_diameter),
        bedTempC: num(file.first_layer_bed_temp),
        thumbnailPath: largestThumbnail(file.thumbnails, dir),
      };
    }),
  };
}

/**
 * Webcam services whose stream is MJPEG, which a browser shows as an image (Moonraker's
 * `[webcam] service` values). The others need a player of their own.
 */
const MJPEG_SERVICES: ReadonlySet<string> = new Set([
  'mjpegstreamer',
  'mjpegstreamer-adaptive',
  'uv4l-mjpeg',
  'ipstream',
]);

/** Moonraker's own port; it serves no camera, the web server on the same host does. */
const MOONRAKER_PORT = '7125';

/**
 * A webcam URL as a browser can load it. Moonraker allows a path relative to its host; that is
 * resolved against the printer's address, without Moonraker's own port 7125, since the camera is
 * served by the web server in front of it. Anything but http and https is left out.
 */
function cameraUrl(value: unknown, baseUrl: string): string | null {
  const raw = text(value);
  if (raw === null) return null;
  try {
    const base = new URL(baseUrl);
    if (base.port === MOONRAKER_PORT) base.port = '';
    const url = new URL(raw, base);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/** `W:H` as a width-to-height ratio, or null when it is not two positive numbers. */
function aspectRatio(value: unknown): number | null {
  const match = /^\s*(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)\s*$/.exec(String(value ?? ''));
  if (match === null) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return width > 0 && height > 0 ? width / height : null;
}

/**
 * The cameras of a `server.webcams.list` answer or a `notify_webcams_changed` notification, with
 * Moonraker's defaults for missing fields. Entries without a name are left out.
 */
export function camerasFrom(answer: unknown, baseUrl: string): Camera[] {
  const webcams = fields(answer).webcams;
  if (!Array.isArray(webcams)) return [];
  const cameras: Camera[] = [];
  for (const webcam of webcams.map(fields)) {
    const name = text(webcam.name);
    if (name === null || farmKey(webcam) !== null) continue;
    const uid = text(webcam.uid);
    const service = text(webcam.service);
    const rotation = webcam.rotation;
    cameras.push({
      name,
      ...(uid === null ? {} : { uid }),
      enabled: webcam.enabled !== false,
      service,
      streamFormat: MJPEG_SERVICES.has(service ?? 'mjpegstreamer') ? 'mjpeg' : 'other',
      streamUrl: cameraUrl(webcam.stream_url, baseUrl),
      snapshotUrl: cameraUrl(webcam.snapshot_url, baseUrl),
      rotation: rotation === 90 || rotation === 180 || rotation === 270 ? rotation : 0,
      flipHorizontal: webcam.flip_horizontal === true,
      flipVertical: webcam.flip_vertical === true,
      aspectRatio: aspectRatio(webcam.aspect_ratio),
    });
  }
  return cameras;
}

/** The key of a webcam entry the farm wrote, by its stream or snapshot URL; null for any other. */
function farmKey(webcam: Record<string, unknown>): string | null {
  return feedKeyOf(text(webcam.stream_url)) ?? feedKeyOf(text(webcam.snapshot_url));
}

/**
 * The farm's own entries of a `server.webcams.list` answer or a `notify_webcams_changed`
 * notification: those whose stream or snapshot URL is one of the farm's camera feeds.
 */
export function farmWebcamsFrom(answer: unknown): FarmWebcam[] {
  const webcams = fields(answer).webcams;
  if (!Array.isArray(webcams)) return [];
  const found: FarmWebcam[] = [];
  for (const webcam of webcams.map(fields)) {
    const name = text(webcam.name);
    const key = farmKey(webcam);
    if (name === null || key === null) continue;
    found.push({ uid: text(webcam.uid), name, key });
  }
  return found;
}

/**
 * The spool from a version 2 `server.spoolman.proxy` answer for `GET /v1/spool/<id>`; null when it is
 * an error or has no spool. Spoolman reports 0 g for a spool nobody weighed or filled in, so 0 g
 * while a filament sensor sees filament is unknown, not empty (spec 4.5.4).
 */
export function spoolFrom(answer: unknown, filamentSeen: boolean): SpoolReading | null {
  const reply = fields(answer);
  if (reply.error !== null && reply.error !== undefined) return null;
  const spool = fields(reply.response);
  const id = num(spool.id);
  if (id === null) return null;
  const filament = fields(spool.filament);
  const remaining = num(spool.remaining_weight);
  const filamentId = num(filament.id);
  const multi = multiColourOf(filament.multi_color_hexes, filament.multi_color_direction);
  return {
    id: String(id),
    filamentId: filamentId === null ? null : String(filamentId),
    material: text(filament.material) ?? '',
    colour: text(filament.color_hex) ?? '',
    remainingG: remaining === 0 && filamentSeen ? null : remaining,
    initialG: num(spool.initial_weight),
    filamentName: text(filament.name),
    vendor: text(fields(filament.vendor).name),
    multiColourHexes: multi?.hexes ?? null,
    multiColourKind: multi?.kind ?? null,
    comment: text(spool.comment),
  };
}

/**
 * The spool's id, filament id and registration time in a version 2 proxy answer for
 * `GET /v1/spool/<id>`; null when Spoolman has no such spool. Rejects any other error, since then
 * Spoolman could not be asked.
 */
export function spoolIdentityFrom(answer: unknown): SpoolIdentity | null {
  const reply = fields(answer);
  const error = fields(reply.error);
  if (reply.error !== null && reply.error !== undefined) {
    if (error.status_code === 404) return null;
    throw new Error(`Spoolman answered ${String(error.status_code ?? 'an error')}`);
  }
  const spool = fields(reply.response);
  const id = num(spool.id);
  if (id === null) return null;
  const filamentId = num(fields(spool.filament).id);
  const registered = text(spool.registered);
  const registeredAt = registered === null ? null : new Date(registered);
  return {
    id: String(id),
    filamentId: filamentId === null ? null : String(filamentId),
    registeredAt:
      registeredAt === null || Number.isNaN(registeredAt.getTime()) ? null : registeredAt,
  };
}

/** The filament id of the spool in a version 2 proxy answer for `GET /v1/spool/<id>`. */
export function filamentIdFrom(answer: unknown): number | null {
  const reply = fields(answer);
  if (reply.error !== null && reply.error !== undefined) return null;
  const id = num(fields(fields(reply.response).filament).id);
  return id !== null && Number.isInteger(id) && id > 0 ? id : null;
}

/**
 * The spools in a version 2 proxy answer for `GET /v1/spool`, each with whether nobody
 * has printed from it yet: no first use and no used weight. Null when the answer is an error.
 */
export function spoolsFrom(answer: unknown): SpoolmanSpool[] | null {
  const reply = fields(answer);
  if ((reply.error !== null && reply.error !== undefined) || !Array.isArray(reply.response)) {
    return null;
  }
  return reply.response.flatMap((item): SpoolmanSpool[] => {
    const spool = spoolFrom({ response: item, error: null }, false);
    if (spool === null) return [];
    const raw = fields(item);
    const usedG = num(raw.used_weight) ?? 0;
    return [{ ...spool, unused: (raw.first_used ?? null) === null && usedG === 0 }];
  });
}

/** A point of Klipper's `[x, y]`; null when it is no pair of numbers. */
function pointOf(value: unknown): BedPoint | null {
  if (!Array.isArray(value) || value.length < 2) return null;
  const [x, y] = value as unknown[];
  return typeof x === 'number' && typeof y === 'number' ? [x, y] : null;
}

/**
 * The objects of Klipper's `exclude_object` status: each with its centre and outline where the file
 * gave them, the names skipped so far and the one printing now.
 */
export function printObjectsFrom(status: Record<string, unknown>): PrintObjects {
  const listed = Array.isArray(status.objects) ? status.objects : [];
  const objects = listed.flatMap((entry): PrintObject[] => {
    if (typeof entry !== 'object' || entry === null) return [];
    const { name, center, polygon } = entry as Record<string, unknown>;
    if (typeof name !== 'string') return [];
    const points = Array.isArray(polygon) ? polygon.map(pointOf) : [];
    const outline = points.every((point) => point !== null) ? (points as BedPoint[]) : [];
    return [{ name, center: pointOf(center), polygon: outline.length >= 3 ? outline : null }];
  });
  const current = status.current_object;
  return {
    objects,
    excluded: namesIn(status.excluded_objects) ?? [],
    current: typeof current === 'string' && current !== '' ? current : null,
  };
}
