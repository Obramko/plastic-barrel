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

describe('a sensor that watches one head', () => {
  it('names the head beside it', async () => {
    const tool = { spool: null, untracked: null, untrackedLast: null, empty: null };
    const tiger = {
      ...whiskers({ state: 'up_to_date', leftAlone: [], needed: false, items: [] }),
      tools: [
        { ...tool, tool: 0 },
        { ...tool, tool: 1 },
      ],
    };
    renderInApp(<FilamentSensorsPanel printer={{ ...tiger, sensorTools: { runout: 1 } }} />, {
      clock,
    });
    expect(await screen.findByText('T1')).toBeInTheDocument();
  });
});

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
