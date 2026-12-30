import { emptySnapshot, type PrinterView } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { readingsOf, stateKey } from './printer-readings.ts';

function printing(overrides: Partial<PrinterView> = {}): PrinterView {
  const snapshot = emptySnapshot('online');
  return {
    id: '00000000-0000-4000-8000-000000000001',
    name: 'Mittens',
    tags: [],
    place: null,
    location: { id: 'farm', name: 'Farm' },
    power: null,
    spool: null,
    profileId: null,
    photo: null,
    hiddenTemperatureSeries: [],
    hiddenCameras: [],
    filesFromPrinterId: null,
    mode: 'auto',
    needsCheck: null,
    state: 'printing',
    snapshot: {
      ...snapshot,
      heaters: [
        {
          id: 'extruder',
          kind: 'extruder',
          temperature: 214.6,
          target: 215,
          power: 0.4,
          maxPower: 1,
        },
        { id: 'heater_bed', kind: 'bed', temperature: 59.8, target: 60, power: 0.2, maxPower: 1 },
      ],
      sensors: [{ id: 'mcu', kind: 'mcu', temperature: 41.2 }],
      job: {
        ...snapshot.job,
        state: 'printing',
        filename: 'laser-mouse.gcode',
        progress: 0.42,
        printDurationS: 1200,
        estimatedTotalS: 3000,
        filamentUsedMm: 1500,
      },
      health: {
        host: { cpuTemperature: 48.1, throttled: [], throttledSinceBoot: [], bootedAtS: 1 },
        drivers: [{ id: 'stepper_x', temperature: 38, faults: [] }],
        softwareWarnings: [],
      },
    },
    capabilities: [],
    cameras: [],
    cameraAccess: 'server',
    remainingS: 1800,
    endsAt: new Date('2026-11-30T15:40:00Z'),
    spoolRunout: null,
    waitingSince: null,
    coolingUntil: null,
    coolingS: 0,
    warnings: [],
    bedLevel: {
      enabled: false,
      availability: 'unknown',
      limitMm: 0.5,
      quickLimitMm: 1,
      latest: { quick: null, controlled: null },
      running: null,
      overdueDays: null,
    },
    ...overrides,
  };
}

/** The same printer a second later: every heater, sensor and the print moved a little. */
function aSecondLater(view: PrinterView): PrinterView {
  const { snapshot } = view;
  return {
    ...view,
    snapshot: {
      ...snapshot,
      heaters: snapshot.heaters.map((h) => ({
        ...h,
        temperature: h.temperature + 0.3,
        power: 0.5,
      })),
      sensors: snapshot.sensors.map((s) => ({ ...s, temperature: s.temperature + 0.1 })),
      job: {
        ...snapshot.job,
        progress: 0.43,
        printDurationS: 1201,
        estimatedTotalS: 3001,
        filamentUsedMm: 1502,
      },
      health: {
        ...snapshot.health,
        host: snapshot.health.host && { ...snapshot.health.host, cpuTemperature: 48.4 },
        drivers: snapshot.health.drivers.map((d) => ({ ...d, temperature: 38.5 })),
      },
    },
    remainingS: 1799,
    endsAt: new Date('2026-11-30T15:40:01Z'),
  };
}

const passes = {
  number: 3,
  planned: 5,
  progress: 0.42,
  remainingS: 600,
  endsAt: new Date('2026-11-30T15:20:00Z'),
  printProgress: 0.48,
  clearsItself: false,
};

describe('the state of a printer view', () => {
  it('stays the same while a pass of a repeated plate moves on, and changes with the pass', () => {
    const key = stateKey(printing({ passes }));
    const moved = {
      ...passes,
      progress: 0.43,
      remainingS: 599,
      endsAt: new Date('2026-11-30T15:20:01Z'),
      printProgress: 0.482,
    };
    expect(stateKey(printing({ passes: moved }))).toBe(key);
    expect(stateKey(printing({ passes: { ...passes, number: 4 } }))).not.toBe(key);
    expect(stateKey(printing({ passes: { ...passes, planned: 4 } }))).not.toBe(key);
    expect(stateKey(printing({ passes: { ...passes, endsAt: null } }))).not.toBe(key);
    expect(stateKey(printing({ passes: null }))).not.toBe(key);
  });

  it('stays the same when only temperatures and the print moved on', () => {
    const view = printing();
    expect(stateKey(aSecondLater(view))).toBe(stateKey(view));
  });

  it('stays the same when a spool runout window moves', () => {
    const runout = { from: new Date('2026-11-30T15:00:00Z'), to: new Date('2026-11-30T15:10:00Z') };
    const view = printing({
      spoolRunout: { ...runout, untilEnd: false, tool: null, likely: null },
    });
    const later = printing({
      spoolRunout: {
        from: new Date('2026-11-30T15:00:30Z'),
        to: new Date('2026-11-30T15:10:30Z'),
        untilEnd: false,
        tool: null,
        likely: null,
      },
    });
    expect(stateKey(later)).toBe(stateKey(view));
  });

  it.each<[string, (view: PrinterView) => PrinterView]>([
    ['the printer state', (v) => ({ ...v, state: 'paused' })],
    [
      'a heater target',
      (v) => ({
        ...v,
        snapshot: { ...v.snapshot, heaters: v.snapshot.heaters.map((h) => ({ ...h, target: 0 })) },
      }),
    ],
    [
      'the job state',
      (v) => ({
        ...v,
        snapshot: { ...v.snapshot, job: { ...v.snapshot.job, state: 'complete' } },
      }),
    ],
    [
      'a driver fault',
      (v) => ({
        ...v,
        snapshot: {
          ...v.snapshot,
          health: {
            ...v.snapshot.health,
            drivers: [{ id: 'stepper_x', temperature: 38, faults: ['overheating'] }],
          },
        },
      }),
    ],
    [
      'a host limit',
      (v) => ({
        ...v,
        snapshot: {
          ...v.snapshot,
          health: {
            ...v.snapshot.health,
            host: {
              cpuTemperature: 48.1,
              throttled: ['throttled'],
              throttledSinceBoot: [],
              bootedAtS: 1,
            },
          },
        },
      }),
    ],
    ['the end of the print appearing', (v) => ({ ...v, remainingS: null, endsAt: null })],
    [
      'a spool runout appearing',
      (v) => ({
        ...v,
        spoolRunout: {
          from: new Date(0),
          to: new Date(0),
          untilEnd: true,
          tool: null,
          likely: null,
        },
      }),
    ],
    ['a check', (v) => ({ ...v, needsCheck: { reason: 'reconnected' } })],
    ['the name', (v) => ({ ...v, name: 'Mittens II' })],
  ])('changes with %s', (_, change) => {
    const view = printing();
    expect(stateKey(change(view))).not.toBe(stateKey(view));
  });
});

describe('the readings of a printer view', () => {
  it('carry what moves while a printer prints, and the id', () => {
    const view = aSecondLater(printing());
    expect(readingsOf(view)).toEqual({
      id: view.id,
      heaters: view.snapshot.heaters,
      sensors: view.snapshot.sensors,
      drivers: view.snapshot.health.drivers,
      cpuTemperature: 48.4,
      job: { progress: 0.43, printDurationS: 1201, estimatedTotalS: 3001, filamentUsedMm: 1502 },
      remainingS: 1799,
      endsAt: view.endsAt,
      spoolRunout: null,
      passes: null,
    });
    expect(readingsOf(printing({ passes })).passes).toEqual(passes);
  });
});
