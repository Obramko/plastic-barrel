import { describe, expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { printer, TEST_NOW } from '../../test/fixtures.ts';
import { legendKey } from './status.ts';

function hot(job: string, running: PrinterView['bedLevel']['running'] = null): PrinterView {
  const view = printer({ name: 'Mittens', state: 'heating' });
  const heater = { id: 'extruder', kind: 'nozzle', temperature: 150, target: 220 };
  return {
    ...view,
    snapshot: { ...view.snapshot, heaters: [heater], job: { ...view.snapshot.job, state: job } },
    bedLevel: { ...view.bedLevel, running },
  } as PrinterView;
}

const measurement = {
  trigger: 'manual',
  phase: 'heating',
  startedAt: TEST_NOW.toISOString(),
} as const;

describe('legendKey', () => {
  it('keeps heating for a print warming up', () => {
    expect(legendKey(hot('printing'), TEST_NOW)).toBe('heating');
  });

  it('gives heat a person set with no print its own key', () => {
    expect(legendKey(hot('standby'), TEST_NOW, true)).toBe('stray_heat');
  });

  it('gives a bed measurement its own key, while it heats and between its steps', () => {
    expect(legendKey(hot('standby', measurement), TEST_NOW, true)).toBe('measuring_bed');
    const between = {
      ...printer({ name: 'Mittens' }),
      bedLevel: hot('standby', measurement).bedLevel,
    };
    expect(legendKey(between, TEST_NOW)).toBe('measuring_bed');
  });
});
