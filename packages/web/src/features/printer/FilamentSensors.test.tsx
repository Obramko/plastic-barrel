import { FakeClock } from '@plastic-barrel/core';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { FilamentSensorsPanel } from './FilamentSensors.tsx';

const clock = new FakeClock(TEST_NOW);

/** Whiskers with one stock sensor and the farm's file where the test puts it. */
function whiskers(farmConfig: NonNullable<PrinterView['farmConfig']>): PrinterView {
  const base = printer({ name: 'Whiskers', farmConfig });
  return {
    ...base,
    snapshot: {
      ...base.snapshot,
      filamentSensors: [{ name: 'runout', kind: 'switch', enabled: true, filamentDetected: true }],
    },
  };
}

describe('the farm’s config file under the filament sensors', () => {
  it('leaves the file’s state to the Klipper config panel', async () => {
    renderInApp(
      <FilamentSensorsPanel
        printer={whiskers({ state: 'not_included', leftAlone: [], needed: true, items: [] })}
      />,
      { clock },
    );
    expect(await screen.findByText('runout')).toBeInTheDocument();
    expect(screen.queryByText(/plastic-barrel/)).toBeNull();
  });

  it('names a sensor the length does not apply to', async () => {
    renderInApp(
      <FilamentSensorsPanel
        printer={whiskers({
          state: 'up_to_date',
          leftAlone: ['tower'],
          needed: true,
          items: [
            {
              kind: 'runout',
              id: '',
              from: 'model',
              state: 'applied',
              overridden: [],
              missing: [],
              differs: [],
            },
          ],
        })}
      />,
      { clock },
    );
    expect(await screen.findByText(/tower runs G-code of its own/)).toBeInTheDocument();
  });
});
