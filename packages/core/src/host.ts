/** One network interface of a printer's host. */
export interface HostNetworkInterface {
  /** As the host names it, such as `wlan0`. */
  name: string;
  /** IP addresses, IPv4 first. */
  addresses: string[];
  /** Bytes received and sent since the host started; null until the host has reported them. */
  rxBytes: number | null;
  txBytes: number | null;
  /** Current traffic in bytes per second; null until the host has reported it. */
  bytesPerSecond: number | null;
}

/**
 * What the computer that runs the printer software reports about itself (spec 4.14). Every part is
 * null, or empty, until the printer has said it.
 */
export interface HostInfo {
  hostname: string | null;
  /** The operating system, such as `Debian GNU/Linux 12 (bookworm)`. */
  distribution: string | null;
  /** The printer software, as it names its versions. */
  versions: { klipper: string | null; moonraker: string | null };
  cpu: {
    model: string | null;
    cores: number | null;
    /** Share of the whole CPU in use, 0 to 100. */
    usagePercent: number | null;
    /** The same per core, in the order the host lists them. */
    coreUsagePercent: number[];
    temperature: number | null;
  };
  memory: { totalKb: number; usedKb: number; availableKb: number } | null;
  /** The disk that holds the print files. */
  disk: { totalBytes: number; usedBytes: number; freeBytes: number } | null;
  network: HostNetworkInterface[];
  /** How long the host has been running. */
  uptimeS: number | null;
}

export function emptyHostInfo(): HostInfo {
  return {
    hostname: null,
    distribution: null,
    versions: { klipper: null, moonraker: null },
    cpu: { model: null, cores: null, usagePercent: null, coreUsagePercent: [], temperature: null },
    memory: null,
    disk: null,
    network: [],
    uptimeS: null,
  };
}

/** A configuration file of a printer, as its software lists it. */
export interface PrinterFile {
  /** Relative to the configuration folder, such as `printer.cfg` or `macros/purr.cfg`. */
  path: string;
  sizeBytes: number;
  modifiedAt: Date;
}

/** The largest configuration file the farm reads; larger ones are refused rather than cut. */
export const CONFIG_FILE_MAX_BYTES = 1024 * 1024;

/** Archives, pictures and compiled files a printer keeps next to its configuration. */
const BINARY_CONFIG_FILE = /\.(zip|gz|tgz|tar|7z|png|jpe?g|gif|webp|bmp|pyc|so|bin|elf)$/i;

/** Whether a configuration file is no text, so it is neither shown nor backed up. */
export function isBinaryConfigFile(path: string): boolean {
  return BINARY_CONFIG_FILE.test(path);
}

/** Why a configuration file could not be read. */
export type PrinterFileProblem = 'not_found' | 'too_large' | 'unavailable';

export class PrinterFileError extends Error {
  readonly problem: PrinterFileProblem;

  constructor(problem: PrinterFileProblem, message: string) {
    super(message);
    this.name = 'PrinterFileError';
    this.problem = problem;
  }
}
