import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { activateLocale } from '../../i18n/i18n.ts';
import { fakeFetch, me } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { TemperaturePanel } from './TemperatureChart.tsx';
import type { TemperatureHistory } from './temperatures.ts';

const clock = new FakeClock(new Date('2026-10-26T23:43:00Z'));
const MITTENS = '00000000-0000-4000-8000-000000000031';

/** Three points, 5 s apart: a nozzle heating towards 240 °C, a bed at 60 °C and the MCU. */
const history: TemperatureHistory = {
  intervalS: 5,
  from: '2026-10-26T23:42:50.000Z',
  series: [
    {
      id: 'temperature_sensor mcu_temp',
      kind: 'mcu',
      temperatures: [41, 41.5, 42],
      targets: null,
      powers: null,
    },
    {
      id: 'heater_bed',
      kind: 'bed',
      temperatures: [59.5, 60.1, 60],
      targets: [60, 60, 60],
      powers: [0.3, 0.3, 0.3],
    },
    {
      id: 'extruder',
      kind: 'extruder',
      temperatures: [180, null, 230.4],
      targets: [240, 240, 240],
      powers: [1, 1, 1],
    },
  ],
};

function serve(answer: TemperatureHistory | null) {
  return fakeFetch((_method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: me() };
    if (path === `/api/printers/${MITTENS}/temperatures`) {
      return answer === null
        ? { status: 500, body: { error: 'boom' } }
        : { status: 200, body: answer };
    }
    return { status: 404, body: { error: 'not here' } };
  });
}

afterEach(() => activateLocale('en'));

describe('temperature panel', () => {
  it('draws one line per heater or sensor, with the targets dashed', async () => {
    const { container } = renderInApp(<TemperaturePanel printerId={MITTENS} />, {
      clock,
      fetch: serve(history),
    });
    await screen.findByRole('table', { name: 'Temperatures over the last 30 minutes' });
    const svg = container.querySelector('svg[aria-hidden="true"]');
    expect(svg?.querySelectorAll('path[data-line="temperature"]')).toHaveLength(3);
    const targets = svg?.querySelectorAll('path[data-line="target"]') ?? [];
    expect(targets).toHaveLength(2);
    for (const target of targets) expect(target.getAttribute('stroke-dasharray')).toBe('5 4');
    // The nozzle's line breaks where a reading is missing.
    const nozzle = svg?.querySelector('[data-series="extruder"] path[data-line="temperature"]');
    expect(nozzle?.getAttribute('d')?.match(/M/g)).toHaveLength(2);
  });

  it('explains that a solid line is the temperature and a dashed one the target', async () => {
    renderInApp(<TemperaturePanel printerId={MITTENS} />, { clock, fetch: serve(history) });
    await screen.findByRole('table');
    const legend = screen.getByRole('list', { name: 'Line styles' });
    expect(
      within(legend)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Solid: temperature', 'Dashed: target']);
  });

  it('reads as a table of the latest, target, lowest and highest values', async () => {
    renderInApp(<TemperaturePanel printerId={MITTENS} />, { clock, fetch: serve(history) });
    const table = await screen.findByRole('table', {
      name: 'Temperatures over the last 30 minutes',
    });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((row) => within(row).getByRole('rowheader').textContent)).toEqual([
      'Nozzle',
      'Bed',
      'mcu_temp',
    ]);
    expect(
      within(rows[0] as HTMLElement)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual(['230.4 °C', '240.0 °C', '180.0 °C', '230.4 °C']);
    expect(within(rows[2] as HTMLElement).getAllByRole('cell')[1]).toHaveTextContent('—');
  });

  it('asks for the last hour when the period changes', async () => {
    const fetch = serve(history);
    renderInApp(<TemperaturePanel printerId={MITTENS} />, { clock, fetch });
    await screen.findByRole('table');
    await userEvent.setup().click(screen.getByRole('radio', { name: '60 min' }));
    await screen.findByRole('table', { name: 'Temperatures over the last 60 minutes' });
    await waitFor(() =>
      expect(fetch.calls.filter((call) => call.path.endsWith('/temperatures'))).toHaveLength(2),
    );
  });

  it('says when there is nothing to draw or the history did not load', async () => {
    renderInApp(<TemperaturePanel printerId={MITTENS} />, {
      clock,
      fetch: serve({ intervalS: 5, from: history.from, series: [] }),
    });
    expect(await screen.findByText(/No temperatures yet/)).toBeInTheDocument();
  });

  it('says when the history did not load', async () => {
    renderInApp(<TemperaturePanel printerId={MITTENS} />, { clock, fetch: serve(null) });
    expect(await screen.findByText('Could not load the temperatures.')).toBeInTheDocument();
  });

  it('speaks Ukrainian', async () => {
    activateLocale('uk');
    renderInApp(<TemperaturePanel printerId={MITTENS} />, { clock, fetch: serve(history) });
    const table = await screen.findByRole('table', { name: 'Температури за останні 30 хвилин' });
    expect(within(table).getByRole('rowheader', { name: 'Сопло' })).toBeInTheDocument();
    expect(screen.getByText('Пунктир: ціль')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Температури' })).toBeInTheDocument();
  });
});
