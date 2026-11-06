import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PrinterSnapshot } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { mergeStatus, type ObjectState, toSnapshot } from './normalize.ts';

type FixtureLine =
  | { type: 'status'; status: ObjectState }
  | { type: 'update'; status: ObjectState }
  | { type: 'notify'; method: string };

/** Replays scrubbed real printer traffic (recorded read-only) through the normaliser. */
function replay(name: string): PrinterSnapshot[] {
  const path = join(import.meta.dirname, '../test/fixtures', `${name}.jsonl`);
  const lines = readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as FixtureLine);
  let state: ObjectState = {};
  const snapshots: PrinterSnapshot[] = [];
  for (const line of lines) {
    if (line.type === 'notify') continue;
    state = line.type === 'status' ? line.status : mergeStatus(state, line.status);
    snapshots.push(
      toSnapshot(state, {
        connection: 'online',
        klippy: 'ready',
        stateMessage: null,
        heaterMaxPower: {},
        sensorKinds: {},
        estimatedTotalS: null,
        host: null,
        softwareWarnings: [],
        ranOut: new Set(),
      }),
    );
  }
  return snapshots;
}

function expectSane(snapshots: PrinterSnapshot[]): void {
  expect(snapshots.length).toBeGreaterThan(10);
  for (const snapshot of snapshots) {
    expect(['standby', 'printing', 'paused', 'complete', 'cancelled', 'error']).toContain(
      snapshot.job.state,
    );
    for (const heater of snapshot.heaters) {
      expect(Number.isFinite(heater.temperature)).toBe(true);
      expect(Number.isFinite(heater.target)).toBe(true);
    }
    if (snapshot.job.progress !== null) {
      expect(snapshot.job.progress).toBeGreaterThanOrEqual(0);
      expect(snapshot.job.progress).toBeLessThanOrEqual(1);
    }
  }
}

describe('recorded printer traffic', () => {
  it('replays a printer with a two-zone bed', () => {
    const snapshots = replay('two-zone-bed');
    expectSane(snapshots);
    const last = snapshots.at(-1);
    expect(
      last?.heaters.filter((heater) => heater.kind === 'bed').map((heater) => heater.id),
    ).toEqual(['heater_bed', 'heater_generic heater_bed_outer']);
  });

  it('replays a printer with a filament motion sensor', () => {
    const snapshots = replay('motion-sensor');
    expectSane(snapshots);
    expect(snapshots.at(-1)?.heaters.some((heater) => heater.kind === 'bed')).toBe(true);
    expect(snapshots.at(-1)?.filamentSensors).toEqual([
      { name: 'switch_sensor', kind: 'switch', enabled: true, filamentDetected: true },
      { name: 'encoder_sensor', kind: 'motion', enabled: true, filamentDetected: false },
    ]);
  });

  it('replays a printer with a single bed heater', () => {
    const snapshots = replay('single-bed');
    expectSane(snapshots);
    expect(snapshots.at(-1)?.heaters.filter((heater) => heater.kind === 'bed')).toHaveLength(1);
  });
});
