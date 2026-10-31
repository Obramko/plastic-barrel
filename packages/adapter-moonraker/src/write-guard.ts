import { READ_ONLY_METHODS } from './adapter.ts';

/**
 * The only G-code the manager sends, as typed steps (H19). `printer.gcode.script` takes nothing
 * else, so a typo or an injected line can never reach a printer as `SAVE_CONFIG` or `M112`.
 */
export type GcodeStep =
  /** Heats one heater the printer listed to a target within its `max_temp`, without waiting. */
  | { kind: 'set_heater'; heater: string; targetC: number }
  /** Switches every heater off. */
  | { kind: 'heaters_off' }
  /** Switches the stepper motors off. */
  | { kind: 'motors_off' };

/** The line of one step. A heater name is a Klipper object name, such as `heater_bed`. */
export function stepLine(step: GcodeStep): string {
  switch (step.kind) {
    case 'set_heater':
      return `SET_HEATER_TEMPERATURE HEATER=${step.heater} TARGET=${step.targetC}`;
    case 'heaters_off':
      return 'TURN_OFF_HEATERS';
    case 'motors_off':
      return 'M84';
  }
}

/** A command the write guard refused; the message says why. */
export class WriteRefusedError extends Error {}

/** The heaters a printer listed, with their `max_temp`. */
export interface GuardedPrinter {
  heaters: Array<{ id: string; maxTempC: number }>;
}

/**
 * The one check every command the manager sends passes first (H19). It checks parameters, not
 * only method names, and throws `WriteRefusedError` for anything it does not know to be safe.
 */
export interface WriteGuard {
  /** Every line must be the line of a typed step, for a heater the printer listed, within its limit. */
  gcode(lines: string[], printer: GuardedPrinter): void;
  /**
   * A read-only method with any parameters; `server.spoolman.post_spool_id` with a numeric
   * `spool_id`; `server.spoolman.proxy` with `request_method` GET, a path under `/v1/spool`, an
   * optional plain query and `use_v2_response`, and no body.
   * `printer.gcode.script` is refused here: its lines go through `gcode`.
   */
  rpc(method: string, params: unknown): void;
  /** Uploads go to the `gcodes` root, under the manager's own folder, and nowhere else. */
  upload(path: string, root: string): void;
}

/** The folder of the `gcodes` root the manager uploads into, so it never touches people's files. */
export const UPLOAD_PREFIX = 'plastic-barrel/';

const HEATER_LINE = /^SET_HEATER_TEMPERATURE HEATER=([A-Za-z0-9_]+) TARGET=(\d+(?:\.\d+)?)$/;
const FIXED_LINES: ReadonlySet<string> = new Set(['TURN_OFF_HEATERS', 'M84']);
const FORBIDDEN = /\b(SAVE_CONFIG|M112|RESTART|FIRMWARE_RESTART)\b/i;

function refuse(message: string): never {
  throw new WriteRefusedError(message);
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function createWriteGuard(): WriteGuard {
  return {
    gcode(lines, printer) {
      if (lines.length === 0) refuse('No G-code to send');
      for (const line of lines) {
        if (FORBIDDEN.test(line)) refuse(`Refusing ${line}`);
        if (FIXED_LINES.has(line)) continue;
        const match = HEATER_LINE.exec(line);
        if (match === null) refuse(`Not a typed step: ${line}`);
        const [, id, target] = match;
        const heater = printer.heaters.find((candidate) => candidate.id === id);
        if (heater === undefined) refuse(`The printer has no heater ${id}`);
        const targetC = Number(target);
        if (!(targetC >= 0 && targetC <= heater.maxTempC)) {
          refuse(`${targetC} °C is outside 0 to ${heater.maxTempC} °C for ${id}`);
        }
      }
    },

    rpc(method, params) {
      if ((READ_ONLY_METHODS as readonly string[]).includes(method)) return;
      const values = record(params);
      if (method === 'server.spoolman.get_spool_id') return;
      if (method === 'server.spoolman.post_spool_id') {
        const id = values.spool_id;
        if (typeof id === 'number' && Number.isInteger(id) && id > 0) return;
        refuse('post_spool_id needs a numeric spool_id');
      }
      if (method === 'server.spoolman.proxy') {
        const { path, query, use_v2_response: v2, request_method: verb, ...rest } = values;
        const safePath = typeof path === 'string' && /^\/v1\/spool(\/\d+)?$/.test(path);
        const safeQuery =
          query === undefined || (typeof query === 'string' && /^[A-Za-z0-9_=&.-]*$/.test(query));
        const known =
          Object.keys(rest).length === 0 && (v2 === undefined || typeof v2 === 'boolean');
        if (verb === 'GET' && safePath && safeQuery && known) return;
        refuse('The Spoolman proxy takes only GET under /v1/spool, with no body');
      }
      refuse(`Refusing ${method}`);
    },

    upload(path, root) {
      if (root !== 'gcodes') refuse(`Uploads go to the gcodes root, not ${root}`);
      const parts = path.split('/');
      if (
        !path.startsWith(UPLOAD_PREFIX) ||
        path.length === UPLOAD_PREFIX.length ||
        parts.some((part) => part === '..' || part === '.' || part === '') ||
        path.includes('\\')
      ) {
        refuse(`Uploads stay under ${UPLOAD_PREFIX}: ${path}`);
      }
    },
  };
}
