import type { BedMeshReading } from './bed-level.ts';
import type { Camera } from './camera.ts';
import type { HostInfo, PrinterFile } from './host.ts';
import type { ConnectionState, PrinterSnapshot } from './printer.ts';
import type { TemperatureSeries } from './temperatures.ts';

/** Features a printer may or may not offer; adapters find them by probing the printer (spec 5.2.3). */
export type Capability =
  | 'status'
  | 'heater_power'
  | 'console_respond'
  | 'exclude_object'
  | 'webcams'
  | 'spoolman'
  | 'filament_sensor'
  | 'filament_motion_sensor'
  /** The printer has a `bed_mesh` section, so it keeps a mesh of its bed. */
  | 'bed_mesh'
  /** The printer has a probe (a probe, BLTouch, Smart Effector, Beacon, Cartographer, Scanner, eddy-current or load-cell section) to measure its bed. */
  | 'bed_probe';

export type AdapterEvent =
  | { type: 'snapshot'; snapshot: PrinterSnapshot }
  | { type: 'console'; line: string }
  | { type: 'capabilities'; capabilities: ReadonlySet<Capability> }
  /** Every camera the printer lists, sent after a connection and whenever the list changes. */
  | { type: 'cameras'; cameras: Camera[] }
  /**
   * Recent temperatures the printer kept itself, one value every `intervalS` seconds, the last one
   * taken now. Sent after a connection so the history has no hole where the manager was away.
   */
  | { type: 'temperature_history'; intervalS: number; series: TemperatureSeries[] }
  /**
   * The printer's bed mesh changed after the adapter had read it: a new mesh was probed, a profile
   * was loaded or the mesh was cleared (an empty matrix). The mesh a connection finds is not an event.
   * `reading.savedProfiles` holds the profiles the printer had saved before the mesh changed, so a
   * new mesh is told from a profile that was loaded.
   */
  | { type: 'bed_mesh'; reading: BedMeshReading }
  /**
   * The spool the printer's Spoolman has active, sent after a connection and whenever it changes;
   * null when none is active. Sent only by a printer that has Spoolman. While Spoolman cannot be
   * reached nothing is sent, so the last spool stays the one to go by.
   */
  | { type: 'spool'; spool: SpoolReading | null };

/** The active spool as Spoolman describes it. */
export interface SpoolReading {
  /** Spoolman's id of the spool. */
  id: string;
  /** The filament's material, such as `PLA`; empty when Spoolman has none. */
  material: string;
  /** The filament's colour as Spoolman keeps it (hex digits without `#`); empty when it has none. */
  colour: string;
  /** Grams left on the spool; null when unknown, such as 0 g while a filament sensor sees filament. */
  remainingG: number | null;
  /** Grams on the spool when it was new; null when Spoolman does not say. */
  initialG: number | null;
}

/** A spool as the printer's Spoolman lists it among the spools of one filament. */
export interface SpoolmanSpool extends SpoolReading {
  /** Whether nobody has printed from it yet: Spoolman has no first use and no used weight. */
  unused: boolean;
}

/** One printer connection. Vendor details stay behind this interface (spec 5.2.2). */
export interface PrinterAdapter {
  start(): void;
  stop(): Promise<void>;
  /** Returns a function that removes the listener. */
  subscribe(listener: (event: AdapterEvent) => void): () => void;
  /** What the printer's host has reported about itself so far; asking it costs nothing. */
  hostInfo(): HostInfo;
  /**
   * The printer's configuration files, asked of the printer now. Rejects with a `PrinterFileError`
   * (`unavailable`) when it cannot be asked.
   */
  configFiles(): Promise<PrinterFile[]>;
  /**
   * One configuration file as text, read from the printer now and never written. Only a path that
   * `configFiles` lists is read, and only up to `maxBytes`; otherwise it rejects with a
   * `PrinterFileError`.
   */
  readConfigFile(path: string, maxBytes: number): Promise<string>;
  /**
   * The bed mesh the printer holds now and the profiles it has saved, asked of the printer and never
   * changed. Null when the printer has no bed mesh; rejects when it cannot be asked.
   */
  bedMesh(): Promise<BedMeshReading | null>;
  /**
   * Makes a spool of the printer's Spoolman the active one. Rejects when the id is not a positive
   * whole number or the printer cannot be asked. Optional: only adapters of printers that can
   * have Spoolman offer it.
   */
  setSpool?(spoolId: string): Promise<void>;
  /**
   * The spools of the same filament as `spoolId` in the printer's Spoolman, archived ones left out,
   * asked and never changed. Rejects when Spoolman cannot be asked. Optional, like `setSpool`.
   */
  sameFilamentSpools?(spoolId: string): Promise<SpoolmanSpool[]>;
}

export function emptySnapshot(connection: ConnectionState = 'connecting'): PrinterSnapshot {
  return {
    connection,
    klippy: null,
    stateMessage: null,
    job: {
      state: 'standby',
      filename: null,
      progress: null,
      printDurationS: null,
      estimatedTotalS: null,
    },
    heaters: [],
    sensors: [],
    filamentSensors: [],
    health: { host: null, drivers: [], softwareWarnings: [] },
  };
}
