import { createHash, randomUUID } from 'node:crypto';
import {
  type AdapterEvent,
  BED_PROFILE,
  type BedMeshReading,
  type BedStep,
  type Capability,
  type CheckedDeletePath,
  type CheckedUploadPath,
  type ConnectionState,
  type ConsoleCommandHelp,
  type ConsoleLine,
  type ControlReadings,
  FARM_CONFIG_FILE,
  type FarmConfigFacts,
  type FarmWebcamWrite,
  type ForceMoveOffer,
  type GcodeEntry,
  type GcodeFolderFile,
  type HistoryJob,
  type HostHealth,
  type HostInfo,
  type JobState,
  type KlipperRestartKind,
  type KlippyState,
  type LevelCommand,
  type LightCandidates,
  type LightDriver,
  type LiveVariable,
  type MacroCall,
  MOVE_FEED_MM_MIN,
  type MoveAxis,
  type PrinterAdapter,
  type PrinterFan,
  type PrinterFile,
  PrinterFileError,
  type PrinterMacro,
  type PrinterSnapshot,
  type PrinterTrail,
  PrinterUploadError,
  type PrintObjects,
  type ResolvedLight,
  RUNOUT_MACRO,
  type ScrewResult,
  type ScrewsTiltConfig,
  type SensorReading,
  type SpoolIdentity,
  type SpoolmanSpool,
  type SpoolReading,
  STAMP_MACRO,
  StartRefused,
  StartUnclear,
} from '@plastic-barrel/core';
import { type ForceMotion, forceMotionFrom, forceMoveSteps } from './force-move.ts';
import { readHistorySince } from './history.ts';
import {
  createLightDriver,
  type LedChannels,
  type LightObjects,
  type LightPort,
} from './light-driver.ts';
import {
  answeredGcodeEntry,
  bedMeshFrom,
  camerasFrom,
  capabilitiesFrom,
  configFilesFrom,
  diskFrom,
  driverStepper,
  farmWebcamsFrom,
  filamentIdFrom,
  filamentSensorName,
  gcodeEntriesFrom,
  gcodeFolderFrom,
  heaterKind,
  historyFrom,
  hostFrom,
  hostInfoFrom,
  isTemperatureSensor,
  JOB_STATES,
  mergeStatus,
  meshAreaFrom,
  type ObjectState,
  type ProcStats,
  printObjectsFrom,
  procStatsFrom,
  ranOutSensors,
  type SystemFacts,
  savedProfilesFrom,
  screwsTiltConfigFrom,
  screwsTiltResultsFrom,
  sensorKinds,
  spoolFrom,
  spoolIdentityFrom,
  spoolsFrom,
  startupGcodeSecondsFrom,
  systemFrom,
  throttleFlags,
  thumbnailOf,
  toSnapshot,
} from './normalize.ts';
import { RpcConnection, RpcError } from './rpc.ts';
import {
  createWriteGuard,
  FLUIDD_CAMERA_KEY,
  FLUIDD_NAMESPACE,
  type GcodeStep,
  type GuardedPrinter,
  stepLine,
  type WriteGuard,
} from './write-guard.ts';

export interface MoonrakerConfig {
  /** Moonraker base URL, optionally with a route prefix, e.g. `http://printer.lan:7125`. */
  baseUrl: string;
  apiKey: string | null;
}

/** Moonraker answers a folder that does not exist yet with 400 and these words, not 404. */
function isMissingFolder(error: unknown): boolean {
  return (
    error instanceof RpcError &&
    (error.code === 404 || (error.code === 400 && /does not exist/i.test(error.message)))
  );
}

export interface MoonrakerOptions {
  version: string;
  backoffInitialMs?: number;
  backoffMaxMs?: number;
  /** The first wait before a failed read of the active spool goes again; it doubles to 5 minutes. */
  spoolRetryMs?: number;
  /** How often to ask whether Klipper is ready while it is not. */
  pollMs?: number;
  requestTimeoutMs?: number;
  /**
   * How long an upload may send nothing and hear nothing before it gives up, so a printer gone
   * silent frees its turn. It is no limit on the whole upload, which may take far longer.
   */
  uploadIdleMs?: number;
  /**
   * How long G-code the manager sends (a light's SET_PIN, SET_LED or macro) may wait for its answer.
   * Klipper runs G-code one command at a time, so a line sent while the bed heats (M190) or a mesh
   * is probed is answered only after that; 20 minutes by default.
   */
  gcodeTimeoutMs?: number;
  /**
   * How long a print start may go unanswered before its outcome counts as unclear. Klipper answers
   * once it took the file, behind any G-code still running; a minute by default.
   */
  printStartTimeoutMs?: number;
  /** How often an idle, ready printer is asked for `server.info` to prove the link is alive. */
  livenessMs?: number;
  /** Sees every raw incoming WebSocket message; used by the development recorder. */
  onRawMessage?: (text: string) => void;
  /**
   * Hears each step of the connection (connecting, identified, Klipper's state, socket lost and the
   * retry delay, request errors), for a debug log. Never given the API key.
   */
  onDebug?: (msg: string, fields: Record<string, unknown>) => void;
}

/**
 * Every JSON-RPC method this adapter sends. All of them only read; anything that acts on a printer
 * arrives in a later milestone and is tested against the simulator only.
 */
export const READ_ONLY_METHODS = [
  'server.connection.identify',
  'server.history.list',
  'server.info',
  'printer.objects.list',
  'printer.objects.query',
  'printer.objects.subscribe',
  'server.files.metadata',
  'server.temperature_store',
  'server.gcode_store',
  'printer.gcode.help',
  'machine.proc_stats',
  'printer.info',
  'machine.system_info',
  'server.files.list',
  'server.files.get_directory',
  'server.webcams.list',
  'machine.device_power.devices',
  'machine.wled.strips',
] as const;

/**
 * The `GET` requests this adapter makes: a configuration file that someone asked to see, a gcode file
 * or thumbnail that someone asked to import or look at. The one other
 * HTTP request is the guarded upload to `UPLOAD_HTTP_PATH`.
 */
export const READ_ONLY_HTTP_PATHS = [
  '/server/files/config/',
  '/server/files/gcodes/',
  '/server/files/logs/klippy.log',
] as const;

/** Where a file goes to a printer; the only `POST` this adapter makes. */
const UPLOAD_HTTP_PATH = '/server/files/upload';

type ReadOnlyMethod = (typeof READ_ONLY_METHODS)[number];

/** The Spoolman methods; the write guard allows each of them only with the parameters it knows. */
type SpoolmanMethod =
  | 'server.spoolman.get_spool_id'
  | 'server.spoolman.proxy'
  | 'server.spoolman.post_spool_id';

/** The farm's webcam entries and Fluidd's camera (ADR 0023); the write guard checks each. */
type WebcamMethod =
  | 'server.webcams.post_item'
  | 'server.webcams.delete_item'
  | 'server.database.get_item'
  | 'server.database.post_item';

/** The light commands besides G-code; the write guard checks each against the printer's lists. */
type LightMethod = 'machine.device_power.post_device' | 'machine.wled.post_strip';

/** Klipper sections that are LEDs `SET_LED` drives. */
const LED_SECTIONS: ReadonlySet<string> = new Set([
  'led',
  'neopixel',
  'dotstar',
  'pca9533',
  'pca9632',
]);

/** What `bed_mesh` tells besides the probed matrix; asked for when the matrix changes. */
const BED_MESH_DETAILS = ['mesh_min', 'mesh_max', 'profile_name', 'profiles'];

const KLIPPY_STATES: ReadonlySet<string> = new Set([
  'ready',
  'startup',
  'shutdown',
  'error',
  'disconnected',
]);

function websocketUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = `${url.pathname.replace(/\/$/, '')}/websocket`;
  return url.toString();
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

/** Klipper's raw config (`configfile.config`): only text values, by section and option. */
function rawConfig(value: unknown): Record<string, Record<string, string>> {
  const result: Record<string, Record<string, string>> = {};
  for (const [section, options] of Object.entries(record(value))) {
    result[section] = Object.fromEntries(
      Object.entries(record(options)).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    );
  }
  return result;
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function sameStrings(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

/**
 * The channels of an LED section, from the settings Klipper parsed: the colour pins a `led` has, a
 * W in every colour order of a `neopixel`. A `dotstar` is red, green and blue; a `pca9533` and a
 * `pca9632` drive four channels. Settings that show nothing leave red, green and blue, which the
 * farm always drove.
 */
function ledChannels(section: string, settings: Record<string, unknown>): LedChannels {
  if (section === 'pca9533' || section === 'pca9632') return 'rgbw';
  if (section === 'led') {
    const rgb = ['red_pin', 'green_pin', 'blue_pin'].some(
      (key) => typeof settings[key] === 'string',
    );
    const white = typeof settings.white_pin === 'string';
    return white ? (rgb ? 'rgbw' : 'white') : 'rgb';
  }
  if (section === 'neopixel') {
    const order = settings.color_order;
    const orders = typeof order === 'string' ? [order] : strings(order);
    return orders.length > 0 && orders.every((one) => /w/i.test(one)) ? 'rgbw' : 'rgb';
  }
  return 'rgb';
}

/**
 * The pins (`output_pin`, `pwm_tool`), LEDs and `gcode_macro`s among Klipper's objects. A pin takes
 * PWM when it is a `pwm_tool` or its section says `pwm: True`; an LED has the channels its section
 * shows.
 */
export function lightObjectsFrom(
  objects: readonly string[],
  settings: Record<string, unknown>,
): LightObjects {
  const result: LightObjects = { pins: new Map(), leds: new Map(), macros: [] };
  for (const object of objects) {
    const space = object.indexOf(' ');
    if (space < 0) continue;
    const section = object.slice(0, space);
    const name = object.slice(space + 1);
    if (section === 'output_pin' || section === 'pwm_tool') {
      const pwm = section === 'pwm_tool' || record(settings[object.toLowerCase()]).pwm === true;
      result.pins.set(name, { object, pwm });
    } else if (LED_SECTIONS.has(section)) {
      result.leds.set(name, {
        object,
        channels: ledChannels(section, record(settings[object.toLowerCase()])),
      });
    } else if (section === 'gcode_macro') {
      result.macros.push(name);
    }
  }
  return result;
}

/** A multipart form built around the file stream, so its length is known without reading the file. */
/** The most the farm reads of `printer.cfg` or its own file to see where the file stands. */
const FARM_CONFIG_READ_MAX_BYTES = 1024 * 1024;

/** The body as text, read no further than `maxBytes`; `path` names it in an error. */
async function bodyText(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
  path: string,
): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const chunk of body) {
      size += chunk.byteLength;
      if (size > maxBytes) throw new PrinterFileError('too_large', `${path} is past the limit`);
      chunks.push(chunk);
    }
  } catch (error) {
    // The request's timeout runs on while the body arrives, so a body that stalls ends up here.
    if (error instanceof PrinterFileError) throw error;
    throw new PrinterFileError('unavailable', `The printer did not send ${path}: ${error}`);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** The include line in `printer.cfg`, not commented out (F213 design 2.2). */
const INCLUDE_LINE = new RegExp(
  `^\\s*\\[include\\s+${FARM_CONFIG_FILE.replace('.', '\\.')}\\]\\s*(?:#.*)?$`,
  'm',
);

function uploadForm(input: {
  root?: 'gcodes' | 'config';
  dir: string;
  name: string;
  open: () => AsyncIterable<Uint8Array>;
  sizeBytes: number;
  sha256: string;
}): { contentType: string; contentLength: number; body: AsyncIterable<Uint8Array> } {
  const boundary = `----pb-${randomUUID()}`;
  const field = (name: string, value: string) =>
    `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
  // Field values travel as they are; only the file name sits in a quoted header parameter.
  const quoted = input.name.replaceAll('"', '\\"');
  const head = Buffer.from(
    field('root', input.root ?? 'gcodes') +
      (input.dir === '' ? '' : field('path', input.dir)) +
      field('checksum', input.sha256) +
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${quoted}"\r\n` +
      'Content-Type: application/octet-stream\r\n\r\n',
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    contentLength: head.byteLength + input.sizeBytes + tail.byteLength,
    body: (async function* () {
      yield head;
      yield* input.open();
      yield tail;
    })(),
  };
}

/** The name `SET_HEATER_TEMPERATURE` knows a heater object by. */
function klipperHeater(objectName: string): string {
  return objectName.replace(/^heater_generic /, '');
}

/** A tool's macro, as Fluidd and Mainsail name it (research: moonraker-multi-tool-spools). */
const TOOL_MACRO = /^gcode_macro T(\d+)$/i;
/** The longest wait before a failed read of the active spool goes again. */
const SPOOL_RETRY_MAX_MS = 5 * 60_000;
/** The longest a timer holds, 24 days: a command typed at the console ends when Klipper says so. */
const NEVER_MS = 2 ** 31 - 1;
/** The commands that leave Klipper wrong about where the axes are, though it calls them homed. */
const MISPLACING = /\b(FORCE_MOVE|SET_KINEMATIC_POSITION)\b/i;

/** A spool id as a macro or a saved variable holds it; null for `None`, nothing or a non-number. */
function spoolIdFrom(value: unknown): string | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? String(value) : null;
}

/** What to ask Klipper for to learn each tool's spool; empty for a printer without tool macros. */
function toolSpoolObjects(
  names: string[],
  fields: string[] | null,
): Record<string, string[] | null> {
  const macros = names.filter((name) => TOOL_MACRO.test(name));
  if (macros.length === 0) return {};
  return {
    ...Object.fromEntries(macros.map((name) => [name, fields])),
    ...(names.includes('save_variables') ? { save_variables: ['variables'] } : {}),
  };
}

/** The spool of each tool among `names`: what its macro holds, else the value saved for it. */
function toolSpoolsFrom(names: string[], status: ObjectState): Record<number, string | null> {
  const saved = record(record(status.save_variables).variables);
  return Object.fromEntries(
    names.flatMap((name) => {
      const tool = TOOL_MACRO.exec(name)?.[1];
      return tool === undefined
        ? []
        : [
            [
              Number(tool),
              spoolIdFrom(record(status[name]).spool_id) ??
                spoolIdFrom(saved[`t${Number(tool)}__spool_id`]),
            ],
          ];
    }),
  );
}

class MoonrakerAdapter implements PrinterAdapter {
  readonly #config: MoonrakerConfig;
  readonly #userAgent: string;
  readonly #backoffInitialMs: number;
  readonly #backoffMaxMs: number;
  readonly #pollMs: number;
  readonly #requestTimeoutMs: number;
  readonly #uploadIdleMs: number;
  readonly #gcodeTimeoutMs: number;
  readonly #printStartTimeoutMs: number;
  readonly #livenessMs: number;
  readonly #onRawMessage: ((text: string) => void) | undefined;
  readonly #onDebug: (msg: string, fields: Record<string, unknown>) => void;
  readonly #listeners = new Set<(event: AdapterEvent) => void>();
  /** Every JSON-RPC call passes it first. */
  readonly #guard: WriteGuard = createWriteGuard();

  #rpc: RpcConnection | null = null;
  #stopped = true;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #livenessTimer: ReturnType<typeof setTimeout> | null = null;
  /** Status updates that arrive while a subscribe call is in flight; applied after its reply. */
  #pendingUpdates: ObjectState[] | null = null;
  #backoffMs: number;
  /** Bumped on every new socket and every ready cycle, so stale async work can tell it is stale. */
  #generation = 0;

  #connection: ConnectionState = 'connecting';
  #klippy: KlippyState | null = null;
  #stateMessage: string | null = null;
  #status: ObjectState = {};
  /** Filament sensors that ran out during the current job (spec 4.5.10). */
  #ranOut: Set<string> = new Set();
  #heaterMaxPower: Record<string, number> = {};
  #sensorKinds: Record<string, SensorReading['kind']> = {};
  #filename: string | null = null;
  #estimatedTotalS: number | null = null;
  #thumbnail: { modifiedS: number } | null = null;
  #host: HostHealth | null = null;
  /** The file `[save_variables]` writes to, as Klipper's config names it; null for none. */
  #savedVariablesFile: string | null = null;
  /** Bumped by every host notification, so an older `machine.proc_stats` answer does not undo one. */
  #hostUpdates = 0;
  #softwareWarnings: string[] = [];
  #system: SystemFacts = systemFrom(null);
  #stats: ProcStats = procStatsFrom(null);
  #disk: HostInfo['disk'] = null;
  /** The uids of the webcam entries the farm wrote, as last read; the guard lets only these be changed. */
  #farmWebcamUids: ReadonlySet<string> = new Set();
  #hostname: string | null = null;
  #klipperVersion: string | null = null;
  #moonrakerVersion: string | null = null;
  /** Bed mesh events are built one after the other, so they leave in the order the meshes changed. */
  #meshQueue: Promise<void> = Promise.resolve();
  /**
   * The profiles the printer had saved when the last bed mesh event was built (or, before the first
   * one, when this connection started); null when they could not be read. Klipper saves a freshly
   * probed mesh into a profile at once, so an event is judged against what was saved before it.
   */
  #savedProfiles: Record<string, number[][]> | null = null;
  /** Whether `server.info` listed the `spoolman` component on this connection. */
  #hasSpoolman = false;
  /** The `T<n>` macros of a printer with Spoolman, by their object names. */
  #toolMacros: string[] = [];
  /** The tool spools sent last, as JSON; null before the first of a connection. */
  #toolSpoolsSent: string | null = null;
  /** The components `server.info` listed when Klipper was last ready; null before that. */
  #components: string[] | null = null;
  /** The heaters with their `max_temp`, for the write guard. */
  #heaterLimits: GuardedPrinter['heaters'] = [];
  #startupGcodeS: number | null = null;
  /** The printer's levelling command, found when Klipper was last ready. */
  #levelling: LevelCommand | null = null;
  /** The printer's bed screws, found when Klipper was last ready; null without them. */
  #screwsTilt: ScrewsTiltConfig | null = null;
  /** Whether Klipper has `[exclude_object]`, found when it was last ready. */
  #excludeObject = false;
  /**
   * The rectangle the printer's `bed_mesh` probes (`mesh_min`, `mesh_max`), found when Klipper was
   * last ready; null without a mesh or on a round bed.
   */
  #meshArea: NonNullable<GuardedPrinter['meshArea']> | null = null;
  /** The fans a person may set (`fan`, `fan_generic …`), found when Klipper was last ready. */
  #fanObjects: string[] = [];
  /** The fans Klipper runs by itself (`heater_fan …`, `controller_fan …`, `temperature_fan …`). */
  #autoFans: string[] = [];
  /** The motors that move each axis while it is not homed; null until Klipper was ready once. */
  #forceMotion: ForceMotion | null = null;
  /** A forced move went since the last homing, so an axis Klipper calls homed may be elsewhere. */
  #forcedSinceHoming = false;
  /** How many tools (`extruder`, `extruder1`, …) the printer has, found when Klipper was last ready. */
  #tools = 0;
  /** The Klipper objects that can be lights, found when Klipper was last ready. */
  #lightObjects: LightObjects = { pins: new Map(), leds: new Map(), macros: [] };
  /** The power devices and WLED strips Moonraker listed when last asked. */
  #deviceNames: string[] = [];
  #stripNames: string[] = [];
  /** Spool reads run one after the other, so the events leave in the order the spools changed. */
  #spoolQueue: Promise<void> = Promise.resolve();
  readonly #spoolRetryInitialMs: number;
  #spoolRetryMs: number;
  #spoolRetryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(config: MoonrakerConfig, options: MoonrakerOptions) {
    this.#config = config;
    this.#userAgent = `plastic-barrel/${options.version}`;
    this.#backoffInitialMs = options.backoffInitialMs ?? 1000;
    this.#spoolRetryInitialMs = options.spoolRetryMs ?? 5_000;
    this.#spoolRetryMs = this.#spoolRetryInitialMs;
    this.#backoffMaxMs = options.backoffMaxMs ?? 30_000;
    this.#pollMs = options.pollMs ?? 2000;
    this.#requestTimeoutMs = options.requestTimeoutMs ?? 10_000;
    this.#uploadIdleMs = options.uploadIdleMs ?? 120_000;
    this.#gcodeTimeoutMs = options.gcodeTimeoutMs ?? 20 * 60_000;
    this.#printStartTimeoutMs = options.printStartTimeoutMs ?? 60_000;
    this.#livenessMs = options.livenessMs ?? 15_000;
    this.#onRawMessage = options.onRawMessage;
    this.#onDebug = options.onDebug ?? (() => {});
    this.#backoffMs = this.#backoffInitialMs;
  }

  subscribe(listener: (event: AdapterEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  start(): void {
    if (!this.#stopped) return;
    this.#stopped = false;
    this.#backoffMs = this.#backoffInitialMs;
    void this.#connect();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#clearSpoolRetry();
    this.#generation++;
    this.#clearTimer();
    this.#clearLiveness();
    const rpc = this.#rpc;
    this.#rpc = null;
    rpc?.close();
  }

  hostInfo(): HostInfo {
    return hostInfoFrom({
      system: this.#system,
      stats: this.#stats,
      disk: this.#disk,
      hostname: this.#hostname,
      klipperVersion: this.#klipperVersion,
      moonrakerVersion: this.#moonrakerVersion,
      host: this.#host,
    });
  }

  async configFiles(): Promise<PrinterFile[]> {
    try {
      return configFilesFrom(await this.#call('server.files.list', { root: 'config' }));
    } catch (error) {
      throw new PrinterFileError('unavailable', `The printer did not list its files: ${error}`);
    }
  }

  async readConfigFile(path: string, maxBytes: number): Promise<string> {
    const file = (await this.configFiles()).find((candidate) => candidate.path === path);
    if (file === undefined) throw new PrinterFileError('not_found', `No config file ${path}`);
    if (file.sizeBytes > maxBytes) {
      throw new PrinterFileError('too_large', `${path} has ${file.sizeBytes} bytes`);
    }
    const encoded = path.split('/').map(encodeURIComponent).join('/');
    let response: Response;
    try {
      response = await this.#httpGet(`/server/files/config/${encoded}`);
    } catch (error) {
      throw new PrinterFileError('unavailable', `The printer did not send ${path}: ${error}`);
    }
    if (response.status === 404) {
      await response.body?.cancel();
      throw new PrinterFileError('not_found', `No config file ${path}`);
    }
    if (!response.ok || response.body === null) {
      await response.body?.cancel();
      throw new PrinterFileError('unavailable', `The printer answered ${response.status}`);
    }
    // The file may have grown since it was listed, so the limit holds while it is read too.
    return bodyText(response.body, maxBytes, path);
  }

  async logEnd(maxBytes: number, signal: AbortSignal): Promise<string> {
    const path = '/server/files/logs/klippy.log';
    let response: Response;
    try {
      response = await this.#httpGet(
        path,
        AbortSignal.any([signal, AbortSignal.timeout(this.#requestTimeoutMs)]),
        { Range: `bytes=-${maxBytes}` },
      );
    } catch (error) {
      throw new PrinterFileError('unavailable', `The printer did not send its log: ${error}`);
    }
    if (!response.ok || response.body === null) {
      await response.body?.cancel();
      throw new PrinterFileError(
        response.status === 404 ? 'not_found' : 'unavailable',
        `The printer answered ${response.status} for its log`,
      );
    }
    const text = await bodyText(response.body, maxBytes, 'klippy.log');
    return response.status === 206 ? text.slice(text.indexOf('\n') + 1) : text;
  }

  async gcodeDirectory(dir: string): Promise<GcodeEntry[]> {
    let answer: unknown;
    try {
      answer = await this.#call('server.files.get_directory', {
        path: dir === '' ? 'gcodes' : `gcodes/${dir}`,
      });
    } catch (error) {
      if (isMissingFolder(error)) return [];
      throw new PrinterFileError('unavailable', `The printer did not list ${dir}: ${error}`);
    }
    return gcodeEntriesFrom(answer, dir);
  }

  async gcodeFolder(dir: string): Promise<{ folders: string[]; files: GcodeFolderFile[] }> {
    try {
      const answer = await this.#call('server.files.get_directory', {
        path: dir === '' ? 'gcodes' : `gcodes/${dir}`,
        extended: true,
      });
      return gcodeFolderFrom(answer, dir);
    } catch (error) {
      if (isMissingFolder(error)) return { folders: [], files: [] };
      throw new PrinterFileError('unavailable', `The printer did not list ${dir}: ${error}`);
    }
  }

  async downloadGcode(path: string): Promise<AsyncIterable<Uint8Array>> {
    const encoded = path.split('/').map(encodeURIComponent).join('/');
    // The timeout covers the printer's answer; a large file may take far longer to arrive.
    const answered = new AbortController();
    const timer = setTimeout(() => answered.abort(), this.#requestTimeoutMs);
    let response: Response;
    try {
      response = await this.#httpGet(`/server/files/gcodes/${encoded}`, answered.signal);
    } catch (error) {
      throw new PrinterFileError('unavailable', `The printer did not send ${path}: ${error}`);
    } finally {
      clearTimeout(timer);
    }
    if (response.status === 404) {
      await response.body?.cancel();
      throw new PrinterFileError('not_found', `No file ${path}`);
    }
    if (!response.ok || response.body === null) {
      await response.body?.cancel();
      throw new PrinterFileError('unavailable', `The printer answered ${response.status}`);
    }
    return response.body;
  }

  async moveGcode(
    from: string,
    to: CheckedUploadPath,
    recordedPaths: ReadonlySet<string>,
  ): Promise<GcodeEntry> {
    this.#guard.move(from, to, recordedPaths);
    if (this.#rpc === null) throw new PrinterUploadError('unavailable', 'Not connected');
    let answer: unknown;
    try {
      answer = await this.#rpc.call('server.files.move', {
        source: `gcodes/${from}`,
        dest: `gcodes/${to}`,
      });
    } catch (error) {
      if (error instanceof RpcError && error.code === 403) {
        throw new PrinterUploadError('in_use', `The printer has ${from} in use`);
      }
      throw new PrinterUploadError('unavailable', `The printer did not move ${from}: ${error}`);
    }
    // The file has moved, so what the printer answered counts even if it can no longer be asked.
    return answeredGcodeEntry(answer) ?? this.#listedEntry(to);
  }

  async gcodeStorage(): Promise<{ files: GcodeEntry[]; disk: HostInfo['disk'] }> {
    try {
      const [listed, root] = await Promise.all([
        this.#call('server.files.list', { root: 'gcodes' }),
        this.#call('server.files.get_directory', { path: 'gcodes' }),
      ]);
      const disk = diskFrom(root);
      if (disk !== null) this.#disk = disk;
      return { files: configFilesFrom(listed), disk };
    } catch (error) {
      throw new PrinterFileError('unavailable', `The printer did not list its files: ${error}`);
    }
  }

  async cleanUpGcode(path: CheckedDeletePath): Promise<void> {
    this.#guard.cleanUp(path, path);
    await this.#delete(path);
  }

  async deleteGcode(path: string, recordedPaths: ReadonlySet<string>): Promise<void> {
    this.#guard.remove(path, recordedPaths);
    await this.#delete(path);
  }

  async #delete(path: string): Promise<void> {
    if (this.#rpc === null) throw new PrinterUploadError('unavailable', 'Not connected');
    try {
      await this.#rpc.call('server.files.delete_file', { path: `gcodes/${path}` });
    } catch (error) {
      if (error instanceof RpcError && error.code === 403) {
        throw new PrinterUploadError('in_use', `The printer has ${path} in use`);
      }
      // A file that is gone already is what was wanted.
      if (error instanceof RpcError && error.code === 404) return;
      throw new PrinterUploadError('unavailable', `The printer did not delete ${path}: ${error}`);
    }
  }

  /** The entry the printer lists for a path it was just given. */
  async #listedEntry(path: string): Promise<GcodeEntry> {
    const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
    let entries: GcodeEntry[];
    try {
      entries = await this.gcodeDirectory(dir);
    } catch (error) {
      throw new PrinterUploadError('unavailable', `The printer did not list ${dir}: ${error}`);
    }
    const entry = entries.find((candidate) => candidate.path === path);
    if (entry === undefined) {
      throw new PrinterUploadError('unavailable', `The printer does not list ${path}`);
    }
    return entry;
  }

  async farmConfigFacts(): Promise<FarmConfigFacts> {
    const listed = record(await this.#call('printer.objects.list')).objects;
    const names = Array.isArray(listed) ? listed.map(String) : [];
    const macros = [STAMP_MACRO, RUNOUT_MACRO].filter((macro) =>
      names.includes(`gcode_macro ${macro}`),
    );
    const objects: Record<string, string[] | null> = { configfile: ['settings', 'config'] };
    for (const macro of macros) objects[`gcode_macro ${macro}`] = null;
    const status = record(record(await this.#call('printer.objects.query', { objects })).status);
    const settings = record(record(status.configfile).settings);
    const switchSensors = names
      .filter((name) => name.startsWith('filament_switch_sensor '))
      .map((name) => {
        const section = record(settings[name.toLowerCase()]);
        return {
          name: name.slice('filament_switch_sensor '.length),
          pauseOnRunout: section.pause_on_runout !== false,
          runoutGcode: typeof section.runout_gcode === 'string' ? section.runout_gcode.trim() : '',
        };
      });
    const version = record(status[`gcode_macro ${STAMP_MACRO}`]).version;
    const loadedLive: Record<string, number> = {};
    const extra = record(status[`gcode_macro ${RUNOUT_MACRO}`]).extra_mm;
    if (typeof extra === 'number') loadedLive[`${RUNOUT_MACRO}.extra_mm`] = extra;
    const files = await this.configFiles();
    const read = async (path: string) =>
      files.some((file) => file.path === path)
        ? this.readConfigFile(path, FARM_CONFIG_READ_MAX_BYTES)
        : null;
    const printerCfg = await read('printer.cfg');
    return {
      switchSensors,
      loadedVersion: typeof version === 'string' && version !== '' ? version : null,
      loadedLive,
      includeLine: printerCfg !== null && INCLUDE_LINE.test(printerCfg),
      fileText: await read(FARM_CONFIG_FILE),
      config: rawConfig(record(status.configfile).config),
    };
  }

  async writeFarmConfig(text: string): Promise<void> {
    this.#guard.configUpload(FARM_CONFIG_FILE);
    const bytes = Buffer.from(text, 'utf8');
    const form = uploadForm({
      root: 'config',
      dir: '',
      name: FARM_CONFIG_FILE,
      open: async function* () {
        yield bytes;
      },
      sizeBytes: bytes.byteLength,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    });
    if (this.#stopped) throw new PrinterUploadError('unavailable', 'Not connected');
    const url = new URL(this.#config.baseUrl);
    url.pathname = `${url.pathname.replace(/\/$/, '')}${UPLOAD_HTTP_PATH}`;
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'User-Agent': this.#userAgent,
          'Content-Type': form.contentType,
          'Content-Length': String(form.contentLength),
          ...(this.#config.apiKey === null ? {} : { 'X-Api-Key': this.#config.apiKey }),
        },
        body: ReadableStream.from(form.body),
        duplex: 'half',
        signal: AbortSignal.timeout(this.#uploadIdleMs),
      } as RequestInit);
      await response.body?.cancel();
    } catch (error) {
      throw new PrinterUploadError(
        'unavailable',
        `The printer did not take ${FARM_CONFIG_FILE}: ${error}`,
      );
    }
    if (!response.ok) {
      throw new PrinterUploadError('unavailable', `The printer answered ${response.status}`);
    }
  }

  async setFarmVariable(variable: LiveVariable): Promise<void> {
    await this.#runSteps([{ kind: 'set_farm_variable', ...variable }]);
  }

  async uploadGcode(input: {
    path: CheckedUploadPath;
    open: () => AsyncIterable<Uint8Array>;
    sizeBytes: number;
    sha256: string;
    signal?: AbortSignal;
    onProgress?: (sentBytes: number) => void;
  }): Promise<GcodeEntry> {
    const { path, onProgress } = input;
    this.#guard.upload(path, 'gcodes', path);
    const slash = path.lastIndexOf('/');
    const dir = slash === -1 ? '' : path.slice(0, slash);
    const form = uploadForm({ ...input, dir, name: path.slice(slash + 1) });
    const stalled = new AbortController();
    let idle = setTimeout(() => stalled.abort(), this.#uploadIdleMs);
    const sent = () => {
      clearTimeout(idle);
      idle = setTimeout(() => stalled.abort(), this.#uploadIdleMs);
    };
    const body = (async function* () {
      let bytes = 0;
      for await (const chunk of form.body) {
        sent();
        yield chunk;
        bytes += chunk.byteLength;
        onProgress?.(Math.min(bytes, input.sizeBytes));
      }
      sent();
    })();
    const signals = input.signal === undefined ? [stalled.signal] : [stalled.signal, input.signal];
    let response: Response;
    let answer: unknown;
    try {
      if (this.#stopped) throw new RpcError(-1, 'Not connected');
      const url = new URL(this.#config.baseUrl);
      url.pathname = `${url.pathname.replace(/\/$/, '')}${UPLOAD_HTTP_PATH}`;
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'User-Agent': this.#userAgent,
          'Content-Type': form.contentType,
          'Content-Length': String(form.contentLength),
          ...(this.#config.apiKey === null ? {} : { 'X-Api-Key': this.#config.apiKey }),
        },
        body: ReadableStream.from(body),
        duplex: 'half',
        signal: AbortSignal.any(signals),
      } as RequestInit);
      answer = await response.json().catch(() => null);
    } catch (error) {
      throw new PrinterUploadError('unavailable', `The printer did not take ${path}: ${error}`);
    } finally {
      clearTimeout(idle);
    }
    if (response.status === 403) {
      throw new PrinterUploadError('in_use', `The printer has ${path} in use`);
    }
    if (response.status === 422) {
      throw new PrinterUploadError('checksum', `The printer got other bytes for ${path}`);
    }
    if (!response.ok) {
      throw new PrinterUploadError('unavailable', `The printer answered ${response.status}`);
    }
    // The file is there, so what the printer answered counts even if it can no longer be asked.
    const entry = answeredGcodeEntry(answer) ?? (await this.#listedEntry(path));
    // A printer that ignores `checksum` can store other bytes and still answer 201, as an old
    // Moonraker does when a second upload takes its temporary file; the size gives that away.
    if (entry.sizeBytes !== input.sizeBytes) {
      throw new PrinterUploadError(
        'checksum',
        `The printer stored ${entry.sizeBytes} bytes of ${path}, not ${input.sizeBytes}`,
      );
    }
    return entry;
  }

  async bedMesh(): Promise<BedMeshReading | null> {
    const status = record(
      record(
        await this.#call('printer.objects.query', {
          objects: { bed_mesh: ['probed_matrix', ...BED_MESH_DETAILS] },
        }),
      ).status,
    );
    const mesh = status.bed_mesh;
    if (mesh === undefined) return null;
    return bedMeshFrom(record(mesh).probed_matrix, record(mesh));
  }

  async toolSpools(): Promise<Record<number, string | null>> {
    const names = await this.#objectNames();
    const objects = toolSpoolObjects(names, ['spool_id']);
    if (Object.keys(objects).length === 0) return {};
    return toolSpoolsFrom(
      names,
      record(record(await this.#call('printer.objects.query', { objects })).status) as ObjectState,
    );
  }

  async setToolSpool(tool: number, spoolId: string | null): Promise<Record<number, string | null>> {
    if (spoolId !== null && spoolIdFrom(Number(spoolId)) !== spoolId) {
      throw new RpcError(-1, `${spoolId} is not a spool id`);
    }
    const names = await this.#objectNames();
    const macro = names.find((name) => Number(TOOL_MACRO.exec(name)?.[1]) === tool);
    if (macro === undefined) throw new RpcError(-1, `The printer has no tool ${tool}`);
    // Asked for by name, a variable the macro does not have reads as null; the whole macro tells.
    const objects = toolSpoolObjects(names, null);
    const read = async () =>
      record(record(await this.#call('printer.objects.query', { objects })).status) as ObjectState;
    const before = await read();
    const inMacro = 'spool_id' in record(before[macro]);
    const saved = record(record(before.save_variables).variables);
    const id = spoolId === null ? null : Number(spoolId);
    const steps: GcodeStep[] = [];
    if (names.includes('save_variables') && (inMacro || `t${tool}__spool_id` in saved)) {
      steps.push({ kind: 'save_tool_spool', tool, spoolId: id });
    }
    if (inMacro) steps.push({ kind: 'set_tool_spool', tool, spoolId: id });
    if (steps.length === 0) return toolSpoolsFrom(names, before);
    await this.#runSteps(steps);
    return toolSpoolsFrom(names, await read());
  }

  /** The names of the printer's Klipper objects, asked now. */
  async #objectNames(): Promise<string[]> {
    const listed = record(await this.#call('printer.objects.list')).objects;
    return Array.isArray(listed) ? listed.filter((name) => typeof name === 'string') : [];
  }

  async setBedTargets(targets: Array<{ heater: string; targetC: number }>): Promise<void> {
    await this.#runSteps(
      targets.map(({ heater, targetC }) => ({
        kind: 'set_heater' as const,
        heater: klipperHeater(heater),
        targetC,
      })),
    );
  }

  heaterLimits(): Array<{ id: string; maxTempC: number }> {
    return this.#heaterLimits;
  }

  startupGcodeS(): number | null {
    return this.#startupGcodeS;
  }

  async heatersOff(): Promise<void> {
    await this.#runSteps([{ kind: 'heaters_off' }]);
  }

  async home(options?: { always?: boolean }): Promise<void> {
    if (options?.always !== true && !this.#forcedSinceHoming) {
      const objects = { toolhead: ['homed_axes'] };
      const status = record(record(await this.#call('printer.objects.query', { objects })).status);
      if (record(status.toolhead).homed_axes === 'xyz') return;
    }
    await this.#runSteps([{ kind: 'home' }]);
    this.#forcedSinceHoming = false;
  }

  async pausePrint(): Promise<void> {
    // A PAUSE macro may park the head first, and Moonraker answers once it is done.
    await this.#jobCall('printer.print.pause');
  }

  async cancelPrint(): Promise<void> {
    await this.#jobCall('printer.print.cancel');
  }

  async #jobCall(method: 'printer.print.pause' | 'printer.print.cancel'): Promise<void> {
    this.#guard.rpc(method, {});
    if (this.#rpc === null) throw new RpcError(-1, 'Not connected');
    await this.#rpc.call(method, {}, { timeoutMs: this.#gcodeTimeoutMs });
  }

  async setHeaterTarget(heater: string, targetC: number): Promise<void> {
    await this.#runSteps([{ kind: 'set_heater', heater: klipperHeater(heater), targetC }]);
  }

  async move(axis: MoveAxis, distanceMm: number): Promise<void> {
    await this.#runSteps([
      { kind: 'move', axis, distanceMm, feedMmMin: MOVE_FEED_MM_MIN[axis] },
      { kind: 'wait_moves' },
    ]);
  }

  forceMoveOffer(): ForceMoveOffer | null {
    return this.#forceMotion === null ? null : { enabled: this.#forceMotion.enabled };
  }

  async forceMove(axis: MoveAxis, distanceMm: number): Promise<void> {
    const steps =
      this.#forceMotion === null ? [] : forceMoveSteps(this.#forceMotion, axis, distanceMm);
    this.#forcedSinceHoming = true;
    await this.#runSteps(steps.length === 0 ? [] : [...steps, { kind: 'wait_moves' }]);
  }

  async consoleLines(count: number): Promise<ConsoleLine[]> {
    const { gcode_store: store } = record(await this.#call('server.gcode_store', { count }));
    return (Array.isArray(store) ? store : []).flatMap((entry) => {
      const { message, time, type } = record(entry);
      if (typeof message !== 'string' || typeof time !== 'number') return [];
      return [{ time, kind: type === 'command' ? 'command' : 'response', text: message }];
    });
  }

  async consoleCommands(): Promise<ConsoleCommandHelp[]> {
    const help = record(await this.#call('printer.gcode.help'));
    return Object.entries(help)
      .map(([name, text]) => ({ name, help: typeof text === 'string' ? text : '' }))
      .sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  async sendConsole(script: string): Promise<void> {
    if (this.#rpc === null) throw new RpcError(-1, 'Not connected');
    if (MISPLACING.test(script)) this.#forcedSinceHoming = true;
    await this.#rpc.call('printer.gcode.script', { script }, { timeoutMs: NEVER_MS });
  }

  async heaterTargets(): Promise<Record<string, number>> {
    const objects = Object.fromEntries(this.#heaterLimits.map(({ id }) => [id, ['target']]));
    const status = record(record(await this.#call('printer.objects.query', { objects })).status);
    return Object.fromEntries(
      Object.entries(status).flatMap(([id, value]) => {
        const { target } = record(value);
        return typeof target === 'number' ? [[id, target]] : [];
      }),
    );
  }

  async babystep(adjustMm: number): Promise<void> {
    await this.#runSteps([{ kind: 'babystep', adjustMm }]);
  }

  async zOffset(): Promise<number> {
    const objects = { gcode_move: ['homing_origin'] };
    const status = record(record(await this.#call('printer.objects.query', { objects })).status);
    const origin = record(status.gcode_move).homing_origin;
    const z = Array.isArray(origin) ? origin[2] : undefined;
    return typeof z === 'number' ? z : 0;
  }

  async printObjects(): Promise<PrintObjects | null> {
    const objects = { exclude_object: ['objects', 'excluded_objects', 'current_object'] };
    const status = record(record(await this.#call('printer.objects.query', { objects })).status);
    if (status.exclude_object === undefined) return null;
    return printObjectsFrom(record(status.exclude_object));
  }

  async excludeObject(name: string): Promise<void> {
    await this.#runSteps([{ kind: 'exclude_object', name }]);
  }

  async endRepeats(): Promise<void> {
    await this.#runSteps([{ kind: 'end_repeats' }]);
  }

  async motorsOff(): Promise<void> {
    await this.#runSteps([{ kind: 'motors_off' }]);
  }

  async level(command: LevelCommand): Promise<void> {
    await this.#runSteps([{ kind: 'level', command }]);
  }

  async bedMeshCalibrate(): Promise<void> {
    await this.#runSteps([{ kind: 'bed_mesh' }]);
  }

  async runBedStep(step: BedStep): Promise<void> {
    switch (step.kind) {
      case 'home':
        // A printer that is homed already keeps its position (bed level 5.3 step 1), unless the step
        // asks to home again.
        return this.home({ always: step.always === true });
      case 'heat':
        return this.#runSteps(
          step.heaters.map(({ id, targetC }) => ({
            kind: 'set_heater' as const,
            heater: klipperHeater(id),
            targetC,
          })),
        );
      case 'park':
        return this.#runSteps([{ kind: 'park', x: step.x, y: step.y, z: step.z }], {
          axisLimits: this.#snapshot().axisLimits,
        });
      case 'probe': {
        // One object over the whole mesh area: `BED_MESH_CALIBRATE ADAPTIVE=1` then probes all of
        // it and saves the mesh into no profile, so nothing is left for SAVE_CONFIG. Klipper marks
        // a saved profile it removes again as pending, which only SAVE_CONFIG or a restart clears.
        // A print's leftover objects go first, or the mesh would cover only them.
        const area = this.#meshArea;
        return this.#runSteps(
          [
            ...(this.#excludeObject ? [{ kind: 'objects_reset' as const }] : []),
            ...(this.#excludeObject && area != null
              ? [{ kind: 'mesh_area' as const, min: area.min, max: area.max }]
              : []),
            { kind: 'bed_measure', lines: step.lines },
          ],
          { measureCommand: step.lines, meshArea: area },
        );
      }
      case 'restore': {
        const profiles = Object.keys((await this.bedMesh())?.savedProfiles ?? {});
        return this.#runSteps(
          [
            ...(this.#excludeObject ? [{ kind: 'objects_reset' as const }] : []),
            // Only a profile the measurement saved: removing it leaves a pending item, but
            // SAVE_CONFIG would otherwise write the farm's mesh into printer.cfg.
            ...(profiles.includes(BED_PROFILE) ? [{ kind: 'mesh_remove' as const }] : []),
            step.profile === null
              ? { kind: 'mesh_clear' }
              : { kind: 'mesh_load', profile: step.profile },
          ],
          { meshProfiles: profiles.filter((name) => name !== BED_PROFILE) },
        );
      }
      case 'off':
        return this.#runSteps([
          ...step.heaterIds.map((id) => ({
            kind: 'set_heater' as const,
            heater: klipperHeater(id),
            targetC: 0,
          })),
          { kind: 'motors_off' },
        ]);
    }
  }

  async screwsTilt(): Promise<void> {
    await this.#runSteps([{ kind: 'screws_tilt' }]);
  }

  screwsTiltConfig(): ScrewsTiltConfig | null {
    return this.#screwsTilt;
  }

  async screwsTiltResults(): Promise<ScrewResult[]> {
    const objects = { screws_tilt_adjust: ['results'] };
    const status = record(record(await this.#call('printer.objects.query', { objects })).status);
    return screwsTiltResultsFrom(status.screws_tilt_adjust);
  }

  async applyZOffset(source: 'probe' | 'endstop'): Promise<void> {
    await this.#runSteps([{ kind: 'apply_z_offset', source }]);
  }

  async saveConfig(): Promise<void> {
    await this.#runSteps([{ kind: 'save_config' }]);
  }

  async savePending(): Promise<boolean> {
    const objects = { configfile: ['save_config_pending'] };
    const status = record(record(await this.#call('printer.objects.query', { objects })).status);
    return record(status.configfile).save_config_pending === true;
  }

  async runBoundMacro(call: MacroCall): Promise<void> {
    const temp =
      call.tempParam != null && call.tempC !== undefined
        ? { param: call.tempParam, valueC: call.tempC }
        : undefined;
    const tool =
      call.toolParam != null && call.tool !== undefined
        ? { param: call.toolParam, index: call.tool }
        : undefined;
    await this.#runSteps(
      [
        {
          kind: 'bound_macro',
          macro: call.macro,
          ...(temp === undefined ? {} : { temp }),
          ...(tool === undefined ? {} : { tool }),
        },
      ],
      {
        binding: {
          macro: call.macro,
          tempParam: call.tempParam ?? null,
          toolParam: call.toolParam ?? null,
        },
      },
    );
  }

  async feedFilament(): Promise<void> {
    await this.#runSteps([{ kind: 'feed_filament' }]);
  }

  async runMacro(name: string): Promise<void> {
    await this.#runSteps([{ kind: 'run_macro', macro: name }]);
  }

  async macros(): Promise<PrinterMacro[]> {
    const list = record(await this.#call('printer.objects.list'));
    const names = (Array.isArray(list.objects) ? list.objects.map(String) : []).filter((name) =>
      name.startsWith('gcode_macro '),
    );
    const objects = { configfile: ['settings'] };
    const status = record(record(await this.#call('printer.objects.query', { objects })).status);
    const settings = record(record(status.configfile).settings);
    return names.map((object) => {
      const description = record(settings[object.toLowerCase()]).description;
      return {
        name: object.slice('gcode_macro '.length),
        description: typeof description === 'string' ? description : null,
      };
    });
  }

  async fans(): Promise<PrinterFan[]> {
    if (this.#fanObjects.length === 0) return [];
    const objects = Object.fromEntries(this.#fanObjects.map((name) => [name, ['speed']]));
    const status = record(record(await this.#call('printer.objects.query', { objects })).status);
    return this.#fanObjects.map((id) => {
      const speed = record(status[id]).speed;
      return {
        id,
        kind: id === 'fan' ? ('part' as const) : ('generic' as const),
        speedPct: typeof speed === 'number' ? Math.round(speed * 100) : 0,
      };
    });
  }

  async setFanSpeed(fan: string, speedPct: number): Promise<void> {
    await this.#runSteps([{ kind: 'set_fan', fan, speedPct }]);
  }

  controlObjects(): { levelling: LevelCommand | null; tools: number; autoFans: string[] } {
    return { levelling: this.#levelling, tools: this.#tools, autoFans: [...this.#autoFans] };
  }

  async controlReadings(): Promise<ControlReadings> {
    const objects = {
      toolhead: ['position', 'homed_axes'],
      configfile: ['save_config_pending_items'],
    };
    const status = record(record(await this.#call('printer.objects.query', { objects })).status);
    const toolhead = record(status.toolhead);
    const homedAxes = typeof toolhead.homed_axes === 'string' ? toolhead.homed_axes : '';
    const [x, y, z] = Array.isArray(toolhead.position) ? toolhead.position : [];
    const homed = ['x', 'y', 'z'].every((axis) => homedAxes.includes(axis));
    const all = typeof x === 'number' && typeof y === 'number' && typeof z === 'number';
    return {
      position: homed && all ? { X: x, Y: y, Z: z } : null,
      homedAxes,
      saveSections: Object.keys(record(record(status.configfile).save_config_pending_items)),
    };
  }

  async resumePrint(): Promise<void> {
    this.#guard.rpc('printer.print.resume', {});
    if (this.#rpc === null) throw new RpcError(-1, 'Not connected');
    // A RESUME macro may heat the nozzle again first, and Moonraker answers once it is done.
    await this.#rpc.call('printer.print.resume', {}, { timeoutMs: this.#printStartTimeoutMs });
  }

  async emergencyStop(): Promise<void> {
    this.#guard.rpc('printer.emergency_stop', {});
    if (this.#rpc === null) throw new RpcError(-1, 'Not connected');
    await this.#rpc.call('printer.emergency_stop');
  }

  async restart(
    kind: KlipperRestartKind,
    options?: { interrupt?: boolean; free?: boolean },
  ): Promise<void> {
    const method = kind === 'firmware' ? 'printer.firmware_restart' : 'printer.restart';
    const interrupt = options?.interrupt === true;
    const free = options?.free === true;
    this.#guard.rpc(method, {}, { ...this.#guarded(), klippy: this.#klippy, interrupt, free });
    if (this.#rpc === null) throw new RpcError(-1, 'Not connected');
    await this.#rpc.call(method);
  }

  async startPrint(path: string, recordedPaths: ReadonlySet<string>): Promise<void> {
    const params = { filename: path };
    try {
      this.#guard.rpc('printer.print.start', params, { ...this.#guarded(), recordedPaths });
    } catch (error) {
      throw new StartRefused(error instanceof Error ? error.message : String(error));
    }
    if (this.#rpc === null) throw new StartRefused('The printer is not connected');
    try {
      await this.#rpc.call('printer.print.start', params, {
        timeoutMs: this.#printStartTimeoutMs,
      });
    } catch (error) {
      if (error instanceof RpcError && error.code !== -1) throw new StartRefused(error.message);
      throw new StartUnclear(error instanceof Error ? error.message : String(error));
    }
  }

  async trail(): Promise<PrinterTrail> {
    const [lastJobId, klipperSent, config] = await Promise.all([
      this.#newestJobId(),
      this.#klipperSent(),
      this.#configDigest(),
    ]);
    return { lastJobId, klipperSent, config };
  }

  /** The id of the newest job in the history, empty for none; null when it could not be read. */
  async #newestJobId(): Promise<string | null> {
    if (this.#components !== null && !this.#components.includes('history')) return null;
    try {
      const jobs = record(
        await this.#call('server.history.list', { limit: 1, order: 'desc' }),
      ).jobs;
      if (!Array.isArray(jobs)) return null;
      if (jobs.length === 0) return '';
      const id = record(jobs[0]).job_id;
      return typeof id === 'string' ? id : null;
    } catch {
      return null;
    }
  }

  /**
   * Klipper's count of messages to the main board (`mcu.last_stats.send_seq`), which starts over when
   * Klipper restarts; null when Klipper does not say.
   */
  async #klipperSent(): Promise<number | null> {
    try {
      const status = record(
        record(await this.#call('printer.objects.query', { objects: { mcu: ['last_stats'] } }))
          .status,
      );
      const sent = record(record(status.mcu).last_stats).send_seq;
      return typeof sent === 'number' ? sent : null;
    } catch {
      return null;
    }
  }

  /**
   * A digest of the names and modification times of the config files Klipper reads: every `.cfg`
   * but the farm's own file and the one `[save_variables]` writes to as macros run.
   */
  async #configDigest(): Promise<string | null> {
    let answer: unknown;
    try {
      answer = await this.#call('server.files.list', { root: 'config' });
    } catch {
      return null;
    }
    if (!Array.isArray(answer)) return null;
    const variables = this.#savedVariablesFile;
    const lines = answer
      .map(record)
      .flatMap((file) => {
        const { path, modified } = file;
        if (typeof path !== 'string' || !path.endsWith('.cfg') || path === FARM_CONFIG_FILE) {
          return [];
        }
        if (variables !== null && (variables === path || variables.endsWith(`/${path}`))) return [];
        return [`${path}\t${String(modified)}`];
      })
      .sort();
    return createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 16);
  }

  async lastJob(): Promise<{ jobId: string; filename: string } | null> {
    let answer: unknown;
    try {
      answer = await this.#call('server.history.list', { limit: 1 });
    } catch {
      return null;
    }
    const jobs = record(answer).jobs;
    const job = record(Array.isArray(jobs) ? jobs[0] : undefined);
    const { job_id: jobId, filename } = job;
    return typeof jobId === 'string' && typeof filename === 'string' ? { jobId, filename } : null;
  }

  async jobsSince(since: Date): Promise<HistoryJob[] | null> {
    // A printer that listed its components and has no history has nothing to ask.
    if (this.#components !== null && !this.#components.includes('history')) return null;
    return readHistorySince((params) => this.#call('server.history.list', params), since);
  }

  async lightCandidates(): Promise<LightCandidates> {
    const objects = this.#lightObjects;
    const devices = this.#components?.includes('power') ? await this.#readDevices() : null;
    const strips = this.#components?.includes('wled')
      ? Object.keys(await this.#readStrips())
      : null;
    return {
      pins: [...objects.pins].map(([name, pin]) => ({ name, pwm: pin.pwm })),
      leds: [...objects.leds].map(([name, led]) => ({ name, colour: led.channels !== 'white' })),
      macros: [...objects.macros],
      devices:
        devices?.map((device) => ({
          name: device.device,
          type: device.type,
          lockedWhilePrinting: device.lockedWhilePrinting,
        })) ?? null,
      strips,
    };
  }

  async writeFarmWebcam(entry: FarmWebcamWrite): Promise<string> {
    const params: Record<string, unknown> =
      entry.uid === null
        ? {
            name: entry.name,
            service: 'mjpegstreamer',
            enabled: true,
            stream_url: entry.streamUrl,
            snapshot_url: entry.snapshotUrl,
            rotation: entry.rotation,
            flip_horizontal: entry.flipHorizontal,
            flip_vertical: entry.flipVertical,
            ...(entry.aspectRatio === null ? {} : { aspect_ratio: entry.aspectRatio }),
          }
        : // A change keeps what a person set on the entry: only its URLs are the farm's to write.
          {
            uid: entry.uid,
            name: entry.name,
            stream_url: entry.streamUrl,
            snapshot_url: entry.snapshotUrl,
          };
    const answer = record(await this.#webcamCall('server.webcams.post_item', params));
    const uid = record(answer.webcam).uid;
    if (typeof uid !== 'string') throw new RpcError(-1, 'Moonraker gave the webcam no uid');
    // The guard knows the entry before Moonraker's notice of the change arrives.
    this.#farmWebcamUids = new Set([...this.#farmWebcamUids, uid]);
    return uid;
  }

  async deleteFarmWebcam(uid: string): Promise<void> {
    await this.#webcamCall('server.webcams.delete_item', { uid });
  }

  async fluiddCamera(): Promise<string | null> {
    try {
      const answer = record(
        await this.#webcamCall('server.database.get_item', {
          namespace: FLUIDD_NAMESPACE,
          key: FLUIDD_CAMERA_KEY,
        }),
      );
      return typeof answer.value === 'string' ? answer.value : null;
    } catch (error) {
      // A Moonraker without the value, or without Fluidd's namespace, answers with an error.
      if (error instanceof RpcError) return null;
      throw error;
    }
  }

  async setFluiddCamera(value: string): Promise<void> {
    await this.#webcamCall('server.database.post_item', {
      namespace: FLUIDD_NAMESPACE,
      key: FLUIDD_CAMERA_KEY,
      value,
    });
  }

  async #webcamCall(method: WebcamMethod, params: Record<string, unknown>): Promise<unknown> {
    this.#guard.rpc(method, params, { ...this.#guarded(), farmWebcamUids: this.#farmWebcamUids });
    if (this.#rpc === null) throw new RpcError(-1, 'Not connected');
    return this.#rpc.call(method, params);
  }

  lightDriver(light: ResolvedLight): LightDriver | null {
    return createLightDriver(this.#lightPort, light);
  }

  /** What the light drivers reach; every write passes the guard with the printer's lists. */
  readonly #lightPort: LightPort = {
    objects: () => {
      // Empty before Klipper's first ready on this adapter, which says nothing about the printer.
      if (this.#components === null) throw new RpcError(-1, 'Not connected');
      return this.#lightObjects;
    },
    steps: (steps) => this.#runSteps(steps),
    query: async (objects) =>
      record(record(await this.#call('printer.objects.query', { objects })).status) as Record<
        string,
        Record<string, unknown>
      >,
    devices: async () =>
      this.#components?.includes('power') === false
        ? null
        : (await this.#readDevices()).map(({ device, status }) => ({ device, status })),
    powerDevice: async (device, action) => {
      if (!this.#deviceNames.includes(device)) await this.#readDevices();
      await this.#lightCall('machine.device_power.post_device', { device, action });
    },
    strips: async () => (this.#components?.includes('wled') === false ? null : this.#readStrips()),
    wledStrip: async (strip, action, brightness) => {
      if (!this.#stripNames.includes(strip)) await this.#readStrips();
      await this.#lightCall('machine.wled.post_strip', {
        strip,
        action,
        ...(brightness === undefined ? {} : { brightness }),
      });
    },
  };

  /** What the write guard checks commands against. */
  #guarded(): GuardedPrinter {
    const objects = this.#lightObjects;
    const job = this.#status.print_stats?.state;
    return {
      macros: [...objects.macros],
      tools: this.#tools,
      forceMotion: this.#forceMotion,
      fans: {
        part: this.#fanObjects.includes('fan'),
        generic: this.#fanObjects
          .filter((name) => name.startsWith('fan_generic '))
          .map((name) => name.slice('fan_generic '.length)),
      },
      job: typeof job === 'string' && JOB_STATES.has(job) ? (job as JobState) : null,
      heaters: this.#heaterLimits.map(({ id, maxTempC }) => ({ id: klipperHeater(id), maxTempC })),
      lights: {
        pins: Object.fromEntries([...objects.pins].map(([name, pin]) => [name, { pwm: pin.pwm }])),
        leds: [...objects.leds.keys()],
        macros: [...objects.macros],
        devices: [...this.#deviceNames],
        strips: [...this.#stripNames],
      },
    };
  }

  /**
   * The one way G-code reaches the printer: typed steps, their lines checked by the guard against
   * the printer's lists, sent as one `printer.gcode.script`. It waits up to `gcodeTimeoutMs`, as
   * the lines wait their turn behind the printer's own G-code.
   */
  async #runSteps(steps: GcodeStep[], extra: Partial<GuardedPrinter> = {}): Promise<void> {
    const lines = steps.map(stepLine);
    this.#guard.gcode(lines, { ...this.#guarded(), ...extra });
    if (this.#rpc === null) throw new RpcError(-1, 'Not connected');
    await this.#rpc.call(
      'printer.gcode.script',
      { script: lines.join('\n') },
      { timeoutMs: this.#gcodeTimeoutMs },
    );
  }

  async #lightCall(method: LightMethod, params: Record<string, unknown>): Promise<unknown> {
    this.#guard.rpc(method, params, this.#guarded());
    if (this.#rpc === null) throw new RpcError(-1, 'Not connected');
    return this.#rpc.call(method, params);
  }

  async #readDevices(): Promise<
    Array<{ device: string; status: string; type: string; lockedWhilePrinting: boolean }>
  > {
    const list = record(await this.#call('machine.device_power.devices'));
    const devices = (Array.isArray(list.devices) ? list.devices : []).map((entry) => {
      const device = record(entry);
      return {
        device: String(device.device ?? ''),
        status: String(device.status ?? ''),
        type: String(device.type ?? ''),
        lockedWhilePrinting: device.locked_while_printing === true,
      };
    });
    this.#deviceNames = devices.map((device) => device.device).filter((name) => name !== '');
    return devices;
  }

  async #readStrips(): Promise<Record<string, { status: string; brightness: number }>> {
    const strips = record(record(await this.#call('machine.wled.strips')).strips);
    const result: Record<string, { status: string; brightness: number }> = {};
    for (const [name, entry] of Object.entries(strips)) {
      const strip = record(entry);
      result[name] = {
        status: String(strip.status ?? ''),
        brightness: typeof strip.brightness === 'number' ? strip.brightness : 255,
      };
    }
    this.#stripNames = Object.keys(result);
    return result;
  }

  async setSpool(spoolId: string): Promise<void> {
    if (!/^[1-9]\d*$/.test(spoolId) || !Number.isSafeInteger(Number(spoolId))) {
      throw new RpcError(-1, `${spoolId} is not a spool id`);
    }
    await this.#call('server.spoolman.post_spool_id', { spool_id: Number(spoolId) });
  }

  async clearSpool(): Promise<void> {
    await this.#call('server.spoolman.post_spool_id', {});
  }

  async sameFilamentSpools(spoolId: string): Promise<SpoolmanSpool[]> {
    if (!/^[1-9]\d*$/.test(spoolId) || !Number.isSafeInteger(Number(spoolId))) {
      throw new RpcError(-1, `${spoolId} is not a spool id`);
    }
    const filamentId = filamentIdFrom(
      await this.#call('server.spoolman.proxy', {
        use_v2_response: true,
        request_method: 'GET',
        path: `/v1/spool/${spoolId}`,
      }),
    );
    if (filamentId === null)
      throw new RpcError(-1, `Spoolman has no filament for spool ${spoolId}`);
    const spools = spoolsFrom(
      await this.#call('server.spoolman.proxy', {
        use_v2_response: true,
        request_method: 'GET',
        path: '/v1/spool',
        query: `filament.id=${filamentId}&allow_archived=false`,
      }),
    );
    if (spools === null) throw new RpcError(-1, 'Spoolman did not list the spools');
    return spools;
  }

  async spoolmanSpool(spoolId: string): Promise<SpoolIdentity | null> {
    if (!/^[1-9]\d*$/.test(spoolId) || !Number.isSafeInteger(Number(spoolId))) {
      throw new RpcError(-1, `${spoolId} is not a spool id`);
    }
    return spoolIdentityFrom(
      await this.#call('server.spoolman.proxy', {
        use_v2_response: true,
        request_method: 'GET',
        path: `/v1/spool/${spoolId}`,
      }),
    );
  }

  /** Sends the one kind of HTTP request this adapter makes (`READ_ONLY_HTTP_PATHS`). */
  #httpGet(
    path: string,
    signal?: AbortSignal,
    headers: Record<string, string> = {},
  ): Promise<Response> {
    if (
      !READ_ONLY_HTTP_PATHS.some((prefix) => path.startsWith(prefix)) ||
      path.split('/').some((part) => part === '..' || part === '.')
    ) {
      return Promise.reject(new RpcError(-1, `Refusing HTTP request for ${path}`));
    }
    if (this.#stopped) return Promise.reject(new RpcError(-1, 'Not connected'));
    const url = new URL(this.#config.baseUrl);
    url.pathname = `${url.pathname.replace(/\/$/, '')}${path}`;
    return fetch(url, {
      method: 'GET',
      headers: {
        'User-Agent': this.#userAgent,
        ...(this.#config.apiKey === null ? {} : { 'X-Api-Key': this.#config.apiKey }),
        ...headers,
      },
      signal: signal ?? AbortSignal.timeout(this.#requestTimeoutMs),
    });
  }

  #emit(event: AdapterEvent): void {
    for (const listener of this.#listeners) {
      try {
        listener(event);
      } catch {
        // A broken listener must not stop the adapter or other listeners.
      }
    }
  }

  #snapshot(): PrinterSnapshot {
    return toSnapshot(this.#status, {
      connection: this.#connection,
      klippy: this.#klippy,
      stateMessage: this.#stateMessage,
      heaterMaxPower: this.#heaterMaxPower,
      sensorKinds: this.#sensorKinds,
      estimatedTotalS: this.#estimatedTotalS,
      thumbnail: this.#thumbnail,
      host: this.#host,
      softwareWarnings: this.#softwareWarnings,
      ranOut: this.#ranOut,
    });
  }

  /** Takes a new status; the one before it tells whether a sensor ran out in between. */
  #setStatus(status: ObjectState): void {
    this.#ranOut = ranOutSensors(this.#ranOut, this.#status, status);
    this.#status = status;
  }

  #emitSnapshot(): void {
    this.#emit({ type: 'snapshot', snapshot: this.#snapshot() });
  }

  #clearTimer(): void {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
  }

  #schedule(ms: number, fn: () => void): void {
    this.#clearTimer();
    this.#timer = setTimeout(() => {
      this.#timer = null;
      fn();
    }, ms);
  }

  #clearLiveness(): void {
    if (this.#livenessTimer !== null) clearTimeout(this.#livenessTimer);
    this.#livenessTimer = null;
  }

  #call(
    method: ReadOnlyMethod | SpoolmanMethod,
    params: Record<string, unknown> = {},
  ): Promise<unknown> {
    try {
      this.#guard.rpc(method, params);
    } catch (error) {
      return Promise.reject(error);
    }
    if (this.#rpc === null) return Promise.reject(new RpcError(-1, 'Not connected'));
    return this.#rpc.call(method, params);
  }

  async #connect(): Promise<void> {
    if (this.#stopped) return;
    const generation = ++this.#generation;
    this.#onDebug('Connecting', { generation });
    let rpc: RpcConnection;
    try {
      rpc = await RpcConnection.open(websocketUrl(this.#config.baseUrl), {
        userAgent: this.#userAgent,
        timeoutMs: this.#requestTimeoutMs,
        ...(this.#onRawMessage === undefined ? {} : { onRawMessage: this.#onRawMessage }),
        onNotification: (method, params) => {
          if (generation === this.#generation || this.#rpc === rpc)
            this.#onNotification(method, params);
        },
        onClose: () => {
          if (this.#rpc === rpc) this.#onSocketLost();
        },
      });
    } catch (error) {
      this.#onDebug('Could not open the socket', { generation, error: problemText(error) });
      this.#onSocketLost();
      return;
    }
    if (this.#stopped || generation !== this.#generation) {
      rpc.close();
      return;
    }
    this.#rpc = rpc;

    try {
      await this.#call('server.connection.identify', {
        client_name: 'plastic-barrel',
        version: this.#userAgent.slice('plastic-barrel/'.length),
        type: 'other',
        url: 'plastic-barrel',
        ...(this.#config.apiKey === null ? {} : { api_key: this.#config.apiKey }),
      });
    } catch (error) {
      this.#onRequestError(error);
      return;
    }
    this.#backoffMs = this.#backoffInitialMs;
    this.#connection = 'online';
    this.#onDebug('Identified', { generation });
    // Moonraker answers for the host without a ready Klipper, so a host that rebooted after a
    // brown-out is known even while Klipper is still down.
    await this.#refreshHost(generation);
    if (this.#stopped || generation !== this.#generation) return;
    void this.#refreshSystem(generation);
    void this.#refreshCameras();
    await this.#pollUntilReady();
  }

  /**
   * 401 from any call means the credentials are wrong (Moonraker may accept identify and reject later
   * calls); a local error (-1: timeout, closed) means the link is not trustworthy, so the socket is
   * dropped and reconnection takes over; a server error is retried by polling.
   */
  #onRequestError(error: unknown): void {
    if (this.#stopped) return;
    const code = error instanceof RpcError ? error.code : -1;
    this.#onDebug('A request failed', { code, error: problemText(error) });
    if (code === 401) {
      const rpc = this.#rpc;
      this.#rpc = null;
      this.#stopped = true;
      this.#clearTimer();
      this.#clearLiveness();
      this.#connection = 'auth_failed';
      this.#klippy = null;
      rpc?.close();
      this.#emitSnapshot();
    } else if (code === -1) {
      const rpc = this.#rpc;
      if (rpc !== null) rpc.close();
      else this.#onSocketLost();
    } else {
      this.#schedule(this.#pollMs, () => void this.#pollUntilReady());
    }
  }

  #scheduleLiveness(): void {
    this.#clearLiveness();
    const generation = this.#generation;
    this.#livenessTimer = setTimeout(async () => {
      this.#livenessTimer = null;
      let info: Record<string, unknown>;
      try {
        info = record(await this.#call('server.info'));
      } catch (error) {
        if (generation === this.#generation) this.#onRequestError(error);
        return;
      }
      if (generation !== this.#generation || this.#stopped) return;
      if (this.#takeWarnings(info)) this.#emitSnapshot();
      if (info.klippy_state === 'ready') {
        this.#scheduleLiveness();
      } else {
        this.#generation++;
        await this.#pollUntilReady();
      }
    }, this.#livenessMs);
  }

  #onSocketLost(): void {
    this.#rpc = null;
    this.#clearLiveness();
    this.#clearSpoolRetry();
    this.#pendingUpdates = null;
    // The host may reboot while the manager is away; what it said before means nothing after.
    this.#host = null;
    this.#stats = procStatsFrom(null);
    if (this.#stopped) return;
    this.#connection = 'unreachable';
    this.#klippy = null;
    this.#emitSnapshot();
    const delay = this.#backoffMs;
    this.#onDebug('Socket lost', { retryInMs: delay });
    this.#backoffMs = Math.min(this.#backoffMs * 2, this.#backoffMaxMs);
    this.#schedule(delay, () => void this.#connect());
  }

  async #pollUntilReady(): Promise<void> {
    const generation = this.#generation;
    let info: Record<string, unknown>;
    try {
      info = record(await this.#call('server.info'));
    } catch (error) {
      if (generation === this.#generation) this.#onRequestError(error);
      return;
    }
    if (generation !== this.#generation || this.#stopped) return;
    this.#takeWarnings(info);
    const state = String(info.klippy_state ?? 'disconnected');
    this.#onDebug(state === 'ready' ? 'Klippy ready' : 'Klippy not ready', { klippy: state });
    if (state === 'ready') {
      await this.#onReady();
      return;
    }
    this.#klippy = KLIPPY_STATES.has(state) ? (state as KlippyState) : 'disconnected';
    if (this.#klippy === 'shutdown' || this.#klippy === 'error') {
      await this.#readPrinterInfo();
      if (generation !== this.#generation || this.#stopped) return;
    } else {
      this.#stateMessage = null;
    }
    this.#emitSnapshot();
    this.#schedule(this.#pollMs, () => void this.#pollUntilReady());
  }

  async #onReady(): Promise<void> {
    this.#clearTimer();
    const generation = ++this.#generation;
    try {
      const list = record(await this.#call('printer.objects.list'));
      const objects = Array.isArray(list.objects) ? list.objects.map(String) : [];
      const info = record(await this.#call('server.info'));
      const components = Array.isArray(info.components) ? info.components.map(String) : [];
      this.#takeWarnings(info);
      // The saved profiles are read here, before the subscription: a mesh it reports came later, so
      // they cannot already hold it, as they would when read after a print start probed one.
      const config = record(
        record(
          await this.#call('printer.objects.query', {
            objects: {
              configfile: ['settings'],
              ...(objects.includes('bed_mesh') ? { bed_mesh: ['profiles'] } : {}),
            },
          }),
        ).status,
      );
      const settings = record(record(config.configfile).settings);
      const mesh = record(config.bed_mesh);
      const savedProfiles = 'profiles' in mesh ? savedProfilesFrom(mesh.profiles) : null;

      this.#heaterMaxPower = {};
      for (const name of objects) {
        const maxPower = record(settings[name.toLowerCase()]).max_power;
        if (heaterKind(name) !== null && typeof maxPower === 'number')
          this.#heaterMaxPower[name] = maxPower;
      }
      this.#sensorKinds = sensorKinds(objects, settings);
      this.#hasSpoolman = components.includes('spoolman');
      this.#components = components;
      this.#heaterLimits = objects
        .filter((name) => heaterKind(name) !== null)
        .flatMap((name) => {
          const maxTemp = record(settings[name.toLowerCase()]).max_temp;
          return typeof maxTemp === 'number' ? [{ id: name, maxTempC: maxTemp }] : [];
        });
      this.#startupGcodeS = startupGcodeSecondsFrom(settings);
      this.#lightObjects = lightObjectsFrom(objects, settings);
      this.#levelling = objects.includes('quad_gantry_level')
        ? 'QUAD_GANTRY_LEVEL'
        : objects.includes('z_tilt')
          ? 'Z_TILT_ADJUST'
          : null;
      this.#screwsTilt = screwsTiltConfigFrom(settings.screws_tilt_adjust);
      this.#excludeObject = objects.includes('exclude_object');
      this.#forceMotion = forceMotionFrom(settings);
      this.#meshArea = meshAreaFrom(settings.bed_mesh);
      const variables = record(settings.save_variables).filename;
      this.#savedVariablesFile = typeof variables === 'string' ? variables : null;
      this.#tools = objects.filter((name) => /^extruder\d*$/.test(name)).length;
      this.#fanObjects = objects.filter(
        (name) => name === 'fan' || name.startsWith('fan_generic '),
      );
      this.#autoFans = objects.filter((name) =>
        /^(heater_fan|controller_fan|temperature_fan) /.test(name),
      );
      const capabilities: Set<Capability> = capabilitiesFrom(
        objects,
        components,
        Object.keys(settings),
      );

      const subscription: Record<string, string[] | null> = {
        webhooks: null,
        print_stats: null,
        virtual_sdcard: ['progress', 'is_active'],
        display_status: ['progress', 'message'],
        toolhead: ['axis_minimum', 'axis_maximum', 'extruder'],
        gcode_move: ['extrude_factor'],
      };
      for (const name of objects) {
        if (heaterKind(name) !== null) subscription[name] = ['temperature', 'target', 'power'];
        if (isTemperatureSensor(name)) subscription[name] = ['temperature'];
        if (driverStepper(name) !== null) subscription[name] = ['drv_status', 'temperature'];
        if (filamentSensorName(name) !== null) {
          subscription[name] = ['filament_detected', 'enabled'];
        }
        // Only the matrix: it changes when a mesh is probed, loaded or cleared, and Moonraker sends
        // a subscribed field only then. The rest is asked for when that happens.
        if (name === 'bed_mesh') subscription[name] = ['probed_matrix'];
        if (name === 'stepper_enable') subscription[name] = ['steppers'];
        if (name === 'exclude_object') subscription[name] = ['excluded_objects'];
        // The farm's runout macro, while it counts the length it prints on (F213 design 4.4).
        if (name === `gcode_macro ${RUNOUT_MACRO}`) subscription[name] = ['start_mm', 'extra_mm'];
      }
      this.#toolMacros = this.#hasSpoolman ? objects.filter((name) => TOOL_MACRO.test(name)) : [];
      if (this.#toolMacros.length > 0) {
        Object.assign(subscription, toolSpoolObjects(objects, ['spool_id']));
      }
      this.#pendingUpdates = [];
      const subscribed = record(
        await this.#call('printer.objects.subscribe', { objects: subscription }),
      );
      const pending = this.#pendingUpdates ?? [];
      this.#pendingUpdates = null;
      if (generation !== this.#generation || this.#stopped) return;

      this.#savedProfiles = savedProfiles;
      // After a reconnect the state cached before it counts as the update before this one.
      this.#setStatus(pending.reduce(mergeStatus, record(subscribed.status) as ObjectState));
      this.#klippy = 'ready';
      this.#stateMessage = null;
      this.#emit({ type: 'capabilities', capabilities });
      this.#emitSnapshot();
      this.#scheduleLiveness();
      await this.#refreshMetadata();
      await this.#readPrinterInfo(false);
      if (await this.#refreshHost(generation)) this.#emitSnapshot();
      await this.#backfillTemperatures(generation);
      this.#refreshSpool();
      this.#toolSpoolsSent = null;
      this.#sendToolSpools();
    } catch (error) {
      this.#pendingUpdates = null;
      if (generation === this.#generation) this.#onRequestError(error);
    }
  }

  /** Takes Moonraker's version and own warnings from a `server.info` answer; true when they changed. */
  #takeWarnings(info: Record<string, unknown>): boolean {
    if (typeof info.moonraker_version === 'string' && info.moonraker_version !== '') {
      this.#moonrakerVersion = info.moonraker_version;
    }
    const warnings = strings(info.warnings);
    if (sameStrings(warnings, this.#softwareWarnings)) return false;
    this.#softwareWarnings = warnings;
    return true;
  }

  /**
   * Sends the bed mesh when a status update carries a new `probed_matrix`. The matrix comes with the
   * update; the area and the profiles are read now.
   *
   * The event's `savedProfiles` are the profiles the printer had saved before this mesh changed: the
   * ones read for the previous event (or at the start of the connection). The profiles read now are
   * kept for the next event, since a fresh `BED_MESH_CALIBRATE` is already saved in them.
   */
  #takeBedMesh(update: Record<string, unknown>): void {
    if (!('probed_matrix' in update)) return;
    const matrix = update.probed_matrix;
    const generation = this.#generation;
    this.#meshQueue = this.#meshQueue.then(async () => {
      if (generation !== this.#generation || this.#stopped) return;
      let details: Record<string, unknown> = {};
      try {
        const answer = await this.#call('printer.objects.query', {
          objects: { bed_mesh: BED_MESH_DETAILS },
        });
        details = record(record(record(answer).status).bed_mesh);
      } catch {
        // The mesh is worth more than its details: it goes out with the area and profiles unknown,
        // not dropped, and a later reading can fill them in.
      }
      if (generation !== this.#generation || this.#stopped) return;
      const before = this.#savedProfiles ?? {};
      if ('profiles' in details) this.#savedProfiles = savedProfilesFrom(details.profiles);
      const reading = bedMeshFrom(matrix, details);
      if (reading !== null)
        this.#emit({ type: 'bed_mesh', reading: { ...reading, savedProfiles: before } });
    });
  }

  /**
   * Takes a shutdown or error and Klipper's reason from a `webhooks` status update, which may arrive
   * before the `printer.info` answer, so no snapshot reports the shutdown without its reason.
   */
  #takeWebhooks(webhooks: Record<string, unknown>): void {
    const state = webhooks.state;
    if (state !== 'shutdown' && state !== 'error') return;
    this.#klippy = state;
    const message = webhooks.state_message;
    if (typeof message === 'string' && message.trim() !== '') this.#stateMessage = message.trim();
  }

  /**
   * Reads `printer.info`: Klipper's version and host name, and with `takeMessage` why Klipper
   * stopped, in its own words. What it does not answer stays as it was.
   */
  async #readPrinterInfo(takeMessage = true): Promise<void> {
    try {
      const info = record(await this.#call('printer.info'));
      if (takeMessage && typeof info.state_message === 'string' && info.state_message !== '') {
        this.#stateMessage = info.state_message.trim();
      }
      if (typeof info.software_version === 'string' && info.software_version !== '') {
        this.#klipperVersion = info.software_version;
      }
      if (typeof info.hostname === 'string' && info.hostname !== '') this.#hostname = info.hostname;
    } catch {
      // The poll that follows finds out whether the link still works.
    }
  }

  /**
   * Reads the host's temperature and throttling (`machine.proc_stats`); notifications keep it current
   * afterwards. A Moonraker that does not answer leaves it as it was. True when it was read; the
   * caller sends the snapshot.
   */
  async #refreshHost(generation: number): Promise<boolean> {
    const updates = this.#hostUpdates;
    let stats: unknown;
    try {
      stats = await this.#call('machine.proc_stats');
    } catch {
      return false;
    }
    if (generation !== this.#generation || this.#stopped) return false;
    const host = hostFrom(stats);
    if (host === null) return false;
    // A notification that arrived meanwhile is newer than the answer; only the start time is new.
    this.#host =
      updates !== this.#hostUpdates && this.#host !== null
        ? { ...this.#host, bootedAtS: host.bootedAtS }
        : host;
    this.#stats = procStatsFrom(stats);
    return true;
  }

  /**
   * What the host says once per connection (`machine.system_info`) and the disk of the print files
   * (`server.files.get_directory`). Neither is needed to follow the printer, so a failure is ignored.
   */
  async #refreshSystem(generation: number): Promise<void> {
    try {
      const system = systemFrom(await this.#call('machine.system_info'));
      if (generation === this.#generation && !this.#stopped) this.#system = system;
    } catch {
      // Older Moonraker or a busy host: the details stay as they were.
    }
    await this.#refreshDisk();
  }

  /**
   * The webcams, once per connection; `notify_webcams_changed` keeps them current afterwards. A
   * Moonraker without the webcam component simply has none. The answer counts for as long as its
   * socket is the open one, however Klipper changes meanwhile.
   */
  async #refreshCameras(): Promise<void> {
    const rpc = this.#rpc;
    let answer: unknown;
    try {
      answer = await this.#call('server.webcams.list');
    } catch {
      return;
    }
    if (rpc !== this.#rpc || this.#stopped) return;
    this.#webcamsRead(answer);
  }

  /** Sends the cameras of a webcam list and the farm's own entries in it, which it keeps for the guard. */
  #webcamsRead(answer: unknown): void {
    const farmWebcams = farmWebcamsFrom(answer);
    this.#farmWebcamUids = new Set(
      farmWebcams.flatMap((webcam) => (webcam.uid === null ? [] : [webcam.uid])),
    );
    this.#emit({
      type: 'cameras',
      cameras: camerasFrom(answer, this.#config.baseUrl),
      farmWebcams,
    });
  }

  async #refreshDisk(): Promise<void> {
    try {
      const disk = diskFrom(await this.#call('server.files.get_directory', { path: 'gcodes' }));
      if (disk !== null) this.#disk = disk;
    } catch {
      // The disk stays as it was.
    }
  }

  /**
   * Reads the active spool and sends it; on a connection and on `notify_active_spool_set`. A printer
   * without Spoolman is not asked. When Spoolman cannot be reached or answers with an error nothing
   * is sent, so the last spool stays the one to go by, and the read goes again later: the printer's
   * Moonraker may time out on Spoolman now and then, and after a restart there is no last spool.
   * The answer counts for as long as its socket is the open one, however Klipper changes meanwhile.
   */
  #refreshSpool(): void {
    if (!this.#hasSpoolman) return;
    const rpc = this.#rpc;
    this.#spoolQueue = this.#spoolQueue.then(async () => {
      if (rpc !== this.#rpc || this.#stopped) return;
      let spool: SpoolReading | null = null;
      try {
        const id = record(await this.#call('server.spoolman.get_spool_id')).spool_id;
        if (id !== null && id !== undefined) {
          if (typeof id !== 'number' || !Number.isInteger(id) || id < 1) return;
          spool = spoolFrom(
            await this.#call('server.spoolman.proxy', {
              use_v2_response: true,
              request_method: 'GET',
              path: `/v1/spool/${id}`,
            }),
            this.#snapshot().filamentSensors.some((s) => s.enabled && s.filamentDetected),
          );
          if (spool === null) {
            this.#retrySpool(rpc);
            return;
          }
        }
      } catch {
        this.#retrySpool(rpc);
        return;
      }
      if (rpc !== this.#rpc || this.#stopped) return;
      this.#clearSpoolRetry();
      this.#emit({ type: 'spool', spool });
    });
  }

  /** Sends the spool of each tool from the cached state, when it differs from what was sent last. */
  #sendToolSpools(): void {
    if (!this.#hasSpoolman) return;
    const spools = toolSpoolsFrom(this.#toolMacros, this.#status);
    const sent = JSON.stringify(spools);
    if (sent === this.#toolSpoolsSent) return;
    this.#toolSpoolsSent = sent;
    this.#emit({ type: 'tool_spools', spools });
  }

  /** Reads the spool again after a wait that doubles with each failure, while `rpc` is open. */
  #retrySpool(rpc: RpcConnection | null): void {
    if (rpc !== this.#rpc || this.#stopped || this.#spoolRetryTimer !== null) return;
    const delay = this.#spoolRetryMs;
    this.#spoolRetryMs = Math.min(delay * 2, SPOOL_RETRY_MAX_MS);
    this.#onDebug('Spool read failed', { retryInMs: delay });
    this.#spoolRetryTimer = setTimeout(() => {
      this.#spoolRetryTimer = null;
      if (rpc === this.#rpc && !this.#stopped) this.#refreshSpool();
    }, delay);
  }

  #clearSpoolRetry(): void {
    if (this.#spoolRetryTimer !== null) clearTimeout(this.#spoolRetryTimer);
    this.#spoolRetryTimer = null;
    this.#spoolRetryMs = this.#spoolRetryInitialMs;
  }

  /**
   * Sends what the printer's own temperature store holds (1 Hz, about 20 minutes), so the history has
   * no hole where the manager was away. A printer without it simply has none.
   */
  async #backfillTemperatures(generation: number): Promise<void> {
    let store: unknown;
    try {
      store = await this.#call('server.temperature_store', { include_monitors: false });
    } catch {
      return;
    }
    if (generation !== this.#generation || this.#stopped) return;
    const series = historyFrom(store, {
      heaterMaxPower: this.#heaterMaxPower,
      sensorKinds: this.#sensorKinds,
    });
    if (series.length > 0) this.#emit({ type: 'temperature_history', intervalS: 1, series });
  }

  async #refreshMetadata(): Promise<void> {
    const filename = this.#status.print_stats?.filename;
    const current = typeof filename === 'string' && filename !== '' ? filename : null;
    if (current === this.#filename) return;
    this.#filename = current;
    this.#estimatedTotalS = null;
    this.#thumbnail = null;
    if (current !== null) {
      try {
        const metadata = record(await this.#call('server.files.metadata', { filename: current }));
        if (this.#filename === current && typeof metadata.estimated_time === 'number') {
          this.#estimatedTotalS = metadata.estimated_time;
        }
        if (this.#filename === current) this.#thumbnail = thumbnailOf(metadata);
      } catch {
        // No metadata (file deleted or not analysed): the ETA falls back to progress.
      }
    }
    this.#emitSnapshot();
  }

  #onNotification(method: string, params: unknown[]): void {
    switch (method) {
      case 'notify_status_update':
        if (this.#pendingUpdates !== null) {
          this.#pendingUpdates.push(record(params[0]) as ObjectState);
          break;
        }
        this.#setStatus(mergeStatus(this.#status, record(params[0]) as ObjectState));
        this.#takeWebhooks(record(record(params[0]).webhooks));
        this.#emitSnapshot();
        this.#takeBedMesh(record(record(params[0]).bed_mesh));
        if (this.#toolSpoolsSent !== null) this.#sendToolSpools();
        // A finished job may have left files behind, such as a timelapse.
        if (
          ['complete', 'cancelled', 'error'].includes(
            String(record(record(params[0]).print_stats).state),
          )
        ) {
          void this.#refreshDisk();
        }
        void this.#refreshMetadata();
        break;
      case 'notify_klippy_ready':
        this.#onDebug('Klippy ready', { notified: true });
        void this.#onReady();
        break;
      case 'notify_klippy_shutdown': {
        this.#onDebug('Klippy shut down', { notified: true });
        // The snapshot waits for Klipper's reason, so the shutdown is reported with it.
        const generation = ++this.#generation;
        this.#clearLiveness();
        this.#klippy = 'shutdown';
        void this.#readPrinterInfo().then(() => {
          if (generation !== this.#generation || this.#stopped) return;
          this.#emitSnapshot();
          this.#schedule(this.#pollMs, () => void this.#pollUntilReady());
        });
        break;
      }
      case 'notify_klippy_disconnected':
        this.#onDebug('Klippy disconnected', { notified: true });
        this.#generation++;
        this.#clearLiveness();
        this.#klippy = 'disconnected';
        this.#stateMessage = null;
        this.#emitSnapshot();
        this.#schedule(this.#pollMs, () => void this.#pollUntilReady());
        break;
      // Until `machine.proc_stats` has answered, the rest of the host is unknown, so a notification
      // alone would claim a healthy host.
      case 'notify_proc_stat_update': {
        this.#stats = procStatsFrom(params[0]);
        const host = this.#host;
        const cpu = hostFrom(params[0])?.cpuTemperature ?? null;
        if (host === null || cpu === host.cpuTemperature) break;
        this.#hostUpdates++;
        this.#host = { ...host, cpuTemperature: cpu };
        this.#emitSnapshot();
        break;
      }
      case 'notify_cpu_throttled': {
        const host = this.#host;
        const bits = record(params[0]).bits;
        if (host === null || typeof bits !== 'number') break;
        this.#hostUpdates++;
        this.#host = { ...host, ...throttleFlags(bits) };
        this.#emitSnapshot();
        break;
      }
      case 'notify_webcams_changed':
        this.#webcamsRead(params[0]);
        break;
      case 'notify_active_spool_set':
        this.#refreshSpool();
        break;
      case 'notify_gcode_response':
        if (typeof params[0] === 'string') this.#emit({ type: 'console', line: params[0] });
        break;
    }
  }
}

/** What went wrong, in words, for the debug log. */
function problemText(error: unknown): string {
  if (error instanceof RpcError) return `${error.code} ${error.message}`;
  return error instanceof Error ? error.message : String(error);
}

export function createMoonrakerAdapter(
  config: MoonrakerConfig,
  options: MoonrakerOptions,
): PrinterAdapter {
  return new MoonrakerAdapter(config, options);
}
