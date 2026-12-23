import type { PrinterView } from '@plastic-barrel/core';

/**
 * What moves all the time while a printer prints or heats: temperatures, heater power, the print's
 * progress and the time it has left, for a repeated plate the pass's too. A client puts them over the printer's last whole view
 * (docs/api/events.md, `printer_readings`).
 */
export interface PrinterReadings {
  id: string;
  heaters: PrinterView['snapshot']['heaters'];
  sensors: PrinterView['snapshot']['sensors'];
  drivers: PrinterView['snapshot']['health']['drivers'];
  /** The host board's temperature; null when the printer does not report its host. */
  cpuTemperature: number | null;
  job: Pick<
    PrinterView['snapshot']['job'],
    'progress' | 'printDurationS' | 'estimatedTotalS' | 'filamentUsedMm'
  >;
  remainingS: PrinterView['remainingS'];
  endsAt: PrinterView['endsAt'];
  spoolRunout: PrinterView['spoolRunout'] | null;
  passes: PrinterView['passes'] | null;
}

export function readingsOf(view: PrinterView): PrinterReadings {
  const { heaters, sensors, health, job } = view.snapshot;
  return {
    id: view.id,
    heaters,
    sensors,
    drivers: health.drivers,
    cpuTemperature: health.host?.cpuTemperature ?? null,
    job: {
      progress: job.progress,
      printDurationS: job.printDurationS,
      estimatedTotalS: job.estimatedTotalS,
      ...(job.filamentUsedMm === undefined ? {} : { filamentUsedMm: job.filamentUsedMm }),
    },
    remainingS: view.remainingS,
    endsAt: view.endsAt,
    spoolRunout: view.spoolRunout ?? null,
    passes: view.passes ?? null,
  };
}

/**
 * Everything of a printer view but its readings: two views with the same key differ only in what
 * `readingsOf` carries. Whether a reading is there at all (a print's end, a spool runout window)
 * is part of the key, and so are heater targets and driver faults.
 */
export function stateKey(view: PrinterView): string {
  const { heaters, sensors, health, job } = view.snapshot;
  const { remainingS, endsAt, spoolRunout, passes, ...rest } = view;
  return JSON.stringify({
    ...rest,
    snapshot: {
      ...view.snapshot,
      heaters: heaters.map(({ temperature: _t, power: _p, ...heater }) => heater),
      sensors: sensors.map(({ temperature: _t, ...sensor }) => sensor),
      job: {
        ...job,
        progress: job.progress === null,
        printDurationS: job.printDurationS === null,
        estimatedTotalS: job.estimatedTotalS === null,
        filamentUsedMm: job.filamentUsedMm == null,
      },
      health: {
        ...health,
        host: health.host === null ? null : { ...health.host, cpuTemperature: null },
        drivers: health.drivers.map(({ temperature: _t, ...driver }) => driver),
      },
    },
    remainingS: remainingS === null,
    endsAt: endsAt === null,
    spoolRunout:
      spoolRunout == null ? null : { untilEnd: spoolRunout.untilEnd, tool: spoolRunout.tool },
    passes:
      passes == null
        ? null
        : {
            number: passes.number,
            planned: passes.planned,
            progress: passes.progress === null,
            remainingS: passes.remainingS === null,
            endsAt: passes.endsAt === null,
            printProgress: passes.printProgress === null,
            clearsItself: passes.clearsItself,
          },
  });
}
