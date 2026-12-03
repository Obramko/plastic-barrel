import { describe, expect, it } from 'vitest';
import { emptySnapshot } from './adapter.ts';
import {
  DEFAULT_HEALTH_LIMITS,
  detectWarnings,
  OVERHEAT_CONFIRM_S,
  type PrinterWarning,
  WARNING_CONDITIONS,
  WARNING_QUIET_S,
  WarningTracker,
} from './health.ts';
import type { PrinterHealth, PrinterSnapshot } from './printer.ts';

function ready(health: Partial<PrinterHealth> = {}, overrides: Partial<PrinterSnapshot> = {}) {
  const snapshot = emptySnapshot('online');
  return {
    ...snapshot,
    klippy: 'ready' as const,
    health: { ...snapshot.health, ...health },
    ...overrides,
  };
}

const coolHost = { cpuTemperature: 50, throttled: [], throttledSinceBoot: [], bootedAtS: null };

function conditions(snapshot: PrinterSnapshot) {
  return detectWarnings(snapshot, DEFAULT_HEALTH_LIMITS).warnings.map((warning) => [
    warning.condition,
    warning.subject,
    warning.severity,
  ]);
}

describe('detectWarnings', () => {
  it('finds nothing on a healthy printer', () => {
    expect(
      conditions(
        ready(
          { host: coolHost, drivers: [{ id: 'stepper_x', temperature: null, faults: [] }] },
          { sensors: [{ id: 'temperature_sensor mcu_temp', kind: 'mcu', temperature: 45 }] },
        ),
      ),
    ).toEqual([]);
  });

  it('warns about a hot, throttled or under-powered host', () => {
    const detection = detectWarnings(
      ready({
        host: {
          cpuTemperature: 83.4,
          throttled: ['under_voltage', 'throttled', 'frequency_capped'],
          throttledSinceBoot: ['under_voltage', 'throttled', 'frequency_capped'],
          bootedAtS: null,
        },
      }),
      DEFAULT_HEALTH_LIMITS,
    );
    expect(detection.warnings).toEqual([
      {
        condition: 'host_under_voltage',
        subject: null,
        severity: 'critical',
        message: null,
        value: null,
      },
      {
        condition: 'host_under_voltage_since_boot',
        subject: null,
        severity: 'warning',
        message: null,
        value: null,
      },
      {
        condition: 'host_throttled',
        subject: null,
        severity: 'warning',
        message: null,
        value: null,
      },
      {
        condition: 'host_overheating',
        subject: null,
        severity: 'warning',
        message: null,
        value: 83.4,
      },
    ]);
  });

  it('tells a dip since boot, keyed on when the host started, from low voltage now', () => {
    const detection = detectWarnings(
      ready({
        host: {
          ...coolHost,
          throttledSinceBoot: ['under_voltage'],
          bootedAtS: 1_793_070_000,
        },
      }),
      DEFAULT_HEALTH_LIMITS,
    );
    expect(detection.warnings).toEqual([
      {
        condition: 'host_under_voltage_since_boot',
        subject: null,
        severity: 'warning',
        message: null,
        value: 1_793_070_000,
      },
    ]);
  });

  it('warns about a hot MCU or host sensor at the limits it is given', () => {
    const snapshot = ready(
      {},
      {
        sensors: [
          { id: 'temperature_sensor mcu_temp', kind: 'mcu', temperature: 71 },
          { id: 'temperature_sensor pi', kind: 'host', temperature: 66 },
          { id: 'temperature_sensor chamber', kind: 'other', temperature: 90 },
        ],
      },
    );
    expect(conditions(snapshot)).toEqual([]);
    expect(
      detectWarnings(snapshot, { hostTemperatureC: 65, mcuTemperatureC: 70 }).warnings,
    ).toEqual([
      {
        condition: 'mcu_overheating',
        subject: 'temperature_sensor mcu_temp',
        severity: 'warning',
        message: null,
        value: 71,
      },
      {
        condition: 'host_overheating',
        subject: 'temperature_sensor pi',
        severity: 'warning',
        message: null,
        value: 66,
      },
    ]);
  });

  it('warns once about a hot host that both proc_stats and a host sensor report', () => {
    const sensors = [{ id: 'temperature_sensor pi', kind: 'host' as const, temperature: 84 }];
    expect(
      detectWarnings(
        ready({ host: { ...coolHost, cpuTemperature: 83 } }, { sensors }),
        DEFAULT_HEALTH_LIMITS,
      ).warnings.map((w) => [w.condition, w.subject, w.value]),
    ).toEqual([['host_overheating', null, 83]]);
    expect(
      detectWarnings(
        ready({ host: { ...coolHost, cpuTemperature: null } }, { sensors }),
        DEFAULT_HEALTH_LIMITS,
      ).warnings.map((w) => [w.condition, w.subject, w.value]),
    ).toEqual([['host_overheating', 'temperature_sensor pi', 84]]);
  });

  it('names the stepper whose driver overheats or shorts', () => {
    expect(
      conditions(
        ready({
          drivers: [
            { id: 'stepper_x', temperature: null, faults: ['overheating'] },
            { id: 'stepper_y', temperature: 151, faults: ['overheated', 'short_circuit'] },
          ],
        }),
      ),
    ).toEqual([
      ['driver_overheating', 'stepper_x', 'warning'],
      ['driver_overheated', 'stepper_y', 'critical'],
      ['driver_short_circuit', 'stepper_y', 'critical'],
    ]);
  });

  it('passes on the printer software warnings and a Klipper shutdown with its message', () => {
    const detection = detectWarnings(
      ready(
        { softwareWarnings: ['Unparsed config option "purr" in section [server]'] },
        { klippy: 'shutdown', stateMessage: "MCU 'mcu' shutdown: Timer too close" },
      ),
      DEFAULT_HEALTH_LIMITS,
    );
    expect(detection.warnings).toEqual([
      {
        condition: 'software_warning',
        subject: 'Unparsed config option "purr" in section [server]',
        severity: 'warning',
        message: 'Unparsed config option "purr" in section [server]',
        value: null,
      },
      {
        condition: 'klipper_shutdown',
        subject: null,
        severity: 'critical',
        message: "MCU 'mcu' shutdown: Timer too close",
        value: null,
      },
    ]);
  });

  it('judges only what the snapshot can know', () => {
    const offline = detectWarnings(
      { ...ready({ host: { ...coolHost, cpuTemperature: 99 } }), connection: 'unreachable' },
      DEFAULT_HEALTH_LIMITS,
    );
    expect(offline).toEqual({ warnings: [], sources: new Set() });
    // While Klipper is down its sensors and drivers are stale; the host is still known.
    const down = detectWarnings(
      ready(
        {
          host: coolHost,
          drivers: [{ id: 'stepper_x', temperature: null, faults: ['overheated'] }],
        },
        { klippy: 'disconnected' },
      ),
      DEFAULT_HEALTH_LIMITS,
    );
    expect(down.warnings).toEqual([]);
    expect([...down.sources].sort()).toEqual(['host', 'klippy', 'software']);
  });
});

function warning(overrides: Partial<PrinterWarning> = {}): PrinterWarning {
  return {
    condition: 'host_overheating',
    subject: null,
    severity: 'warning',
    message: null,
    value: 82,
    ...overrides,
  };
}

const T0 = Date.parse('2026-10-27T03:00:00Z');
const at = (seconds: number) => new Date(T0 + seconds * 1000);
const hostOnly = new Set(['host', 'software', 'klippy', 'klipper'] as const);

describe('WarningTracker', () => {
  it('raises a warning once it lasts and keeps it open while it lasts', () => {
    const tracker = new WarningTracker();
    // An overheating board must read hot for a while before it counts (F189).
    const first = tracker.update(at(0), { warnings: [warning()], sources: hostOnly });
    expect(first.raised).toEqual([]);
    const later = OVERHEAT_CONFIRM_S;
    const confirmed = tracker.update(at(later), { warnings: [warning()], sources: hostOnly });
    expect(confirmed.raised).toEqual([warning()]);
    tracker.open(warning(), 'log-1', at(later));
    expect(tracker.update(at(later + 1), { warnings: [warning()], sources: hostOnly })).toEqual({
      raised: [],
      cleared: [],
    });
    expect(tracker.list()).toEqual([{ ...warning(), id: 'log-1', raisedAt: at(later) }]);
  });

  it('raises a warning that needs no confirming at once', () => {
    const tracker = new WarningTracker();
    const throttled = warning({ condition: 'host_throttled', value: null });
    expect(tracker.update(at(0), { warnings: [throttled], sources: hostOnly }).raised).toEqual([
      throttled,
    ]);
  });

  it('clears a warning only after it has stayed away for the quiet period', () => {
    const tracker = new WarningTracker();
    tracker.open(warning(), 'log-1', at(0));
    expect(tracker.update(at(10), { warnings: [], sources: hostOnly }).cleared).toEqual([]);
    // It comes back within the quiet period: still the same occurrence.
    expect(tracker.update(at(100), { warnings: [warning()], sources: hostOnly }).raised).toEqual(
      [],
    );
    expect(
      tracker.update(at(100 + WARNING_QUIET_S - 1), { warnings: [], sources: hostOnly }).cleared,
    ).toEqual([]);
    const cleared = tracker.update(at(100 + WARNING_QUIET_S), { warnings: [], sources: hostOnly });
    expect(cleared.cleared.map((open) => open.id)).toEqual(['log-1']);
    expect(tracker.list()).toEqual([]);
    expect(tracker.update(at(1000), { warnings: [warning()], sources: hostOnly }).raised).toEqual(
      [],
    );
    expect(
      tracker.update(at(1000 + OVERHEAT_CONFIRM_S), { warnings: [warning()], sources: hostOnly })
        .raised,
    ).toEqual([warning()]);
  });

  it('tells warnings apart by condition and subject', () => {
    const tracker = new WarningTracker();
    tracker.open(warning({ condition: 'driver_overheating', subject: 'stepper_x' }), 'x', at(0));
    const change = tracker.update(at(1), {
      warnings: [
        warning({ condition: 'driver_overheating', subject: 'stepper_x' }),
        warning({ condition: 'driver_overheating', subject: 'stepper_y' }),
      ],
      sources: hostOnly,
    });
    expect(change.raised.map((raised) => raised.subject)).toEqual(['stepper_y']);
  });

  it('reports a dip since boot once per boot of the host and does not show it', () => {
    const tracker = new WarningTracker();
    const dip = (bootedAtS: number) =>
      warning({
        condition: 'host_under_voltage_since_boot',
        severity: 'warning',
        value: bootedAtS,
      });
    const lowNow = warning({ condition: 'host_under_voltage', severity: 'critical', value: null });
    expect(tracker.update(at(0), { warnings: [dip(1000)], sources: hostOnly }).raised).toEqual([
      dip(1000),
    ]);
    tracker.open(dip(1000), 'log-1', at(0));
    expect(tracker.list()).toEqual([]);
    // Read again later, the host's start time wobbles by a second or two: still the same boot.
    expect(
      tracker.update(at(WARNING_QUIET_S * 4), { warnings: [dip(1001)], sources: hostOnly }),
    ).toEqual({ raised: [], cleared: [] });
    // A dip in force now is a warning of its own.
    const now = tracker.update(at(WARNING_QUIET_S * 5), {
      warnings: [lowNow, dip(1000)],
      sources: hostOnly,
    });
    expect(now).toEqual({ raised: [lowNow], cleared: [] });
    tracker.open(lowNow, 'log-2', at(WARNING_QUIET_S * 5));
    expect(tracker.list().map((open) => open.id)).toEqual(['log-2']);
    // The host browns out and starts again: a new boot, a new entry.
    const reboot = tracker.update(at(WARNING_QUIET_S * 5 + 60), {
      warnings: [dip(5000)],
      sources: hostOnly,
    });
    expect(reboot.raised).toEqual([dip(5000)]);
    expect(reboot.cleared.map((open) => open.id)).toEqual(['log-1']);
  });

  it('keeps a warning open while nothing can be known about it', () => {
    const tracker = new WarningTracker(
      [
        {
          ...warning({ condition: 'driver_overheated', subject: 'stepper_x' }),
          id: 'log-7',
          raisedAt: at(0),
        },
      ],
      at(0),
    );
    expect(
      tracker.update(at(WARNING_QUIET_S * 2), { warnings: [], sources: new Set(['host']) }).cleared,
    ).toEqual([]);
    expect(
      tracker
        .update(at(WARNING_QUIET_S * 3), { warnings: [], sources: new Set(['klipper']) })
        .cleared.map((open) => open.id),
    ).toEqual(['log-7']);
  });
});

describe('bed_out_of_level', () => {
  const bed = (origin: 'quick' | 'controlled' = 'controlled') =>
    warning({
      condition: 'bed_out_of_level',
      subject: origin,
      message: '0.67 mm over 0.5 mm',
      value: 0.67,
    });

  it('is a warning of the bed source that notifies nothing by itself', () => {
    expect(WARNING_CONDITIONS.bed_out_of_level).toEqual({
      severity: 'warning',
      source: 'bed',
      notifies: false,
      quiet: false,
      shown: true,
    });
  });

  it('is never detected from a snapshot', () => {
    const detection = detectWarnings(
      ready({ host: coolHost }, { sensors: [{ id: 'bed', kind: 'other', temperature: 60 }] }),
      DEFAULT_HEALTH_LIMITS,
    );
    expect(detection.warnings.map((found) => found.condition)).not.toContain('bed_out_of_level');
    expect([...detection.sources]).not.toContain('bed');
  });

  it('is never cleared by a snapshot, however long it stays away', () => {
    const tracker = new WarningTracker();
    tracker.open(bed(), 'log-1', at(0));
    // A healthy, ready printer: every source a snapshot can know is known, and nothing is wrong.
    const detection = detectWarnings(ready({ host: coolHost }), DEFAULT_HEALTH_LIMITS);
    expect([...detection.sources].sort()).toEqual(['host', 'klipper', 'klippy', 'software']);
    const result = tracker.update(at(WARNING_QUIET_S * 10), detection);
    expect(result).toEqual({ raised: [], cleared: [] });
    expect(tracker.list().map((open) => open.id)).toEqual(['log-1']);
  });

  it('closes on request and returns the warning', () => {
    const tracker = new WarningTracker();
    tracker.open(bed('quick'), 'log-1', at(0));
    expect(tracker.close('bed_out_of_level', 'quick')).toEqual({
      ...bed('quick'),
      id: 'log-1',
      raisedAt: at(0),
    });
    expect(tracker.list()).toEqual([]);
  });

  it('closes nothing when no such warning is open', () => {
    const tracker = new WarningTracker();
    tracker.open(bed('quick'), 'log-1', at(0));
    expect(tracker.close('bed_out_of_level', 'controlled')).toBeNull();
    expect(tracker.close('host_overheating', null)).toBeNull();
    expect(tracker.list().map((open) => open.id)).toEqual(['log-1']);
  });

  it('revises a warning keeping its id and the time it was raised', () => {
    const tracker = new WarningTracker();
    tracker.open(bed('quick'), 'log-1', at(5));
    tracker.revise('bed_out_of_level', 'quick', {
      subject: 'controlled',
      message: '0.67 mm over 0.6 mm',
      value: 0.67,
    });
    expect(tracker.list()).toEqual([
      {
        ...bed('quick'),
        subject: 'controlled',
        message: '0.67 mm over 0.6 mm',
        value: 0.67,
        id: 'log-1',
        raisedAt: at(5),
      },
    ]);
    expect(tracker.close('bed_out_of_level', 'quick')).toBeNull();
    expect(tracker.close('bed_out_of_level', 'controlled')?.id).toBe('log-1');
  });

  it('ignores a revision of a warning that is not open', () => {
    const tracker = new WarningTracker();
    tracker.revise('bed_out_of_level', 'quick', { subject: 'controlled' });
    expect(tracker.list()).toEqual([]);
  });
});

describe('a temperature that does not last (F189)', () => {
  const mcu = (temperature: number, overrides: Partial<PrinterSnapshot> = {}) =>
    ready(
      { host: coolHost },
      {
        sensors: [{ id: 'temperature_sensor mcu_temp', kind: 'mcu', temperature }],
        ...overrides,
      },
    );
  const detect = (snapshot: PrinterSnapshot) => detectWarnings(snapshot, DEFAULT_HEALTH_LIMITS);

  it('takes a reading no board can reach for a sensor fault, not overheating', () => {
    expect(conditions(mcu(162.09))).toEqual([]);
    expect(
      conditions(ready({ host: { ...coolHost, cpuTemperature: 151 } }, { sensors: [] })),
    ).toEqual([]);
  });

  it('one hot reading as Tiger loses power, among normal ones, raises nothing', () => {
    const tracker = new WarningTracker();
    const raised: string[] = [];
    const step = (seconds: number, snapshot: PrinterSnapshot) => {
      for (const warning of tracker.update(at(seconds), detect(snapshot)).raised) {
        raised.push(warning.condition);
        tracker.open(warning, `log-${seconds}`, at(seconds));
      }
    };
    step(0, mcu(30.2));
    step(1, mcu(30.3));
    // The plug is pulled: one reading of 95 °C, then the printer is gone.
    step(2, mcu(95));
    step(3, emptySnapshot('unreachable'));
    step(60, emptySnapshot('unreachable'));
    // It comes back with the same wild reading cached, then cool.
    step(120, mcu(95));
    step(121, mcu(31.2, { klippy: 'startup' }));
    step(125, mcu(31.1));
    step(140, mcu(31.0));
    expect(raised).toEqual([]);
    expect(tracker.list()).toEqual([]);
  });

  it('a hot reading in a burst under a second raises nothing', () => {
    const tracker = new WarningTracker();
    expect(tracker.update(at(0), detect(mcu(90))).raised).toEqual([]);
    expect(tracker.update(at(0.5), detect(mcu(91))).raised).toEqual([]);
    expect(tracker.update(at(1), detect(mcu(30))).raised).toEqual([]);
    expect(tracker.update(at(20), detect(mcu(30))).raised).toEqual([]);
  });

  it('a board that climbs and stays hot still warns, once', () => {
    const tracker = new WarningTracker();
    const raised: number[] = [];
    for (const [seconds, temperature] of [
      [0, 70],
      [5, 79],
      [10, 82],
      [15, 84],
      [20, 85],
      [25, 86],
    ] as const) {
      for (const warning of tracker.update(at(seconds), detect(mcu(temperature))).raised) {
        raised.push(warning.value ?? 0);
        tracker.open(warning, `log-${seconds}`, at(seconds));
      }
    }
    expect(raised).toEqual([85]);
  });
});
