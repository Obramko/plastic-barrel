import type { ConnectionState, PrinterSnapshot } from './printer.ts';

/** Features a printer may or may not offer; adapters find them by probing the printer (spec 5.2.3). */
export type Capability =
  | 'status'
  | 'heater_power'
  | 'console_respond'
  | 'exclude_object'
  | 'webcams'
  | 'spoolman'
  | 'filament_sensor'
  | 'filament_motion_sensor';

export type AdapterEvent =
  | { type: 'snapshot'; snapshot: PrinterSnapshot }
  | { type: 'console'; line: string }
  | { type: 'capabilities'; capabilities: ReadonlySet<Capability> };

/** One printer connection. Vendor details stay behind this interface (spec 5.2.2). */
export interface PrinterAdapter {
  start(): void;
  stop(): Promise<void>;
  /** Returns a function that removes the listener. */
  subscribe(listener: (event: AdapterEvent) => void): () => void;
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
  };
}
