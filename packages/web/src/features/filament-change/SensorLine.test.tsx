import { FakeClock } from '@plastic-barrel/core';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { fakeFetch, printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { SensorLine } from './SensorLine.tsx';

type Sensor = PrinterView['snapshot']['filamentSensors'][number];

function sensor(overrides: Partial<Sensor> = {}): Sensor {
  return { name: 'runout', kind: 'switch', enabled: true, filamentDetected: true, ...overrides };
}

function show(
  filamentSensors: Sensor[],
  { tool = 0, ...overrides }: Partial<PrinterView> & { tool?: number } = {},
  connection: PrinterView['snapshot']['connection'] = 'online',
) {
  const view = printer(overrides);
  renderInApp(
    <>
      <p>The step</p>
      <SensorLine
        printer={{ ...view, snapshot: { ...view.snapshot, connection, filamentSensors } }}
        tool={tool}
      />
    </>,
    { clock: new FakeClock(TEST_NOW), fetch: fakeFetch(() => ({ status: 404 })) },
  );
}

describe('SensorLine', () => {
  it('says whether the sensor sees filament', async () => {
    show([sensor()]);
    expect(await screen.findByRole('status')).toHaveTextContent('Filament sensorFilament present');
  });

  it('says that there is none', async () => {
    show([sensor({ filamentDetected: false })]);
    expect(await screen.findByRole('status')).toHaveTextContent('Filament sensorNo filament');
  });

  it('gives no reading of a sensor that is off', async () => {
    show([sensor({ enabled: false })]);
    expect(await screen.findByRole('status')).toHaveTextContent('Filament sensorSensor off');
  });

  it('gives no old reading of a printer out of reach', async () => {
    show([sensor()], {}, 'unreachable');
    expect(await screen.findByRole('status')).toHaveTextContent('Filament sensorNo connection');
  });

  it('keeps to the sensors of the head, by name when there are several', async () => {
    show(
      [
        sensor({ name: 'left' }),
        sensor({ name: 'right', filamentDetected: false }),
        sensor({ name: 'lid' }),
      ],
      {
        tool: 1,
        tools: [{ tool: 0 }, { tool: 1 }] as NonNullable<PrinterView['tools']>,
        sensorTools: { left: 0, right: 1 },
      },
    );
    expect(await screen.findByRole('status')).toHaveTextContent(
      'rightNo filamentlidFilament present',
    );
    expect(screen.queryByText('left')).not.toBeInTheDocument();
  });

  it('shows nothing without a sensor, or for one that only sees movement', async () => {
    show([sensor({ kind: 'motion' })]);
    expect(await screen.findByText('The step')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
