import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { activateLocale } from '../../i18n/i18n.ts';
import { fakeFetch, me, printer } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { BedLevelPanel } from './BedLevelPanel.tsx';
import type { BedMeasurement } from './bedChart.ts';
import type { BedMesh, LatestMeshes } from './bedMesh.ts';

const clock = new FakeClock(new Date('2026-10-26T23:43:00Z'));
const MITTENS = '00000000-0000-4000-8000-000000000031';

let counter = 0;
function run(overrides: Partial<BedMeasurement>): BedMeasurement {
  counter += 1;
  return {
    id: `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`,
    kind: 'controlled',
    outcome: 'done',
    trigger: 'automatic',
    startedAt: '2026-10-10T10:00:00.000Z',
    durationS: 600,
    bedTemperatureC: 60,
    nozzleTemperatureC: null,
    deviationMm: 0.2,
    limitMm: 0.5,
    error: null,
    ...overrides,
  };
}

function quick(startedAt: string, deviationMm: number): BedMeasurement {
  return run({ kind: 'quick', trigger: 'automatic', startedAt, deviationMm, limitMm: 1 });
}

/** Mittens over three months: steady controlled values, quick meshes that scatter. Newest first. */
const history: BedMeasurement[] = [
  run({ startedAt: '2026-10-20T10:00:00.000Z', deviationMm: 0.21 }),
  quick('2026-10-18T10:00:00.000Z', 0.2),
  quick('2026-10-12T10:00:00.000Z', 0.25),
  run({
    outcome: 'failed',
    startedAt: '2026-10-05T10:00:00.000Z',
    deviationMm: null,
    error: 'Probe triggered prematurely',
  }),
  quick('2026-10-01T10:00:00.000Z', 0.3),
  run({ startedAt: '2026-09-15T10:00:00.000Z', deviationMm: 0.19 }),
  quick('2026-09-10T10:00:00.000Z', 0.18),
  run({
    kind: 'quick',
    outcome: 'interrupted',
    startedAt: '2026-09-08T10:00:00.000Z',
    deviationMm: null,
  }),
  quick('2026-09-01T10:00:00.000Z', 0.22),
  run({ startedAt: '2026-08-01T10:00:00.000Z', deviationMm: 0.18 }),
  quick('2026-07-30T10:00:00.000Z', 0.15),
];

function checked(overrides: Partial<PrinterView['bedLevel']> = {}): PrinterView {
  return printer({
    id: MITTENS,
    bedLevel: {
      enabled: true,
      availability: 'available',
      limitMm: 0.5,
      quickLimitMm: 1,
      latest: {
        controlled: { at: '2026-10-20T10:00:00.000Z', deviationMm: 0.21, limitMm: 0.5 },
        quick: { at: '2026-10-18T10:00:00.000Z', deviationMm: 0.2, limitMm: 1 },
      },
      running: null,
      overdueDays: null,
      ...overrides,
    },
  });
}

/** Mittens' newest controlled mesh: a raised back left corner and a dip in the middle. */
const mesh: BedMesh = {
  ...run({ startedAt: '2026-10-20T10:00:00.000Z', deviationMm: 0.27 }),
  points: [
    [-0.01, -0.02, 0.0],
    [-0.03, -0.05, 0.01],
    [0.22, 0.04, 0.02],
  ],
  areaMin: [20, 20],
  areaMax: [220, 220],
};

function serve(
  items: BedMeasurement[] | null,
  meshes: LatestMeshes | null = { controlled: null, quick: null },
) {
  const asked: URLSearchParams[] = [];
  const saved: unknown[] = [];
  const fetch = fakeFetch((method, path, body, query) => {
    if (path === '/api/auth/me') return { status: 200, body: me() };
    if (path === `/api/printers/${MITTENS}/bed-measurements/latest`) {
      return meshes === null
        ? { status: 500, body: { error: 'boom' } }
        : { status: 200, body: meshes };
    }
    if (path === '/api/settings/mine' && method === 'PUT') {
      saved.push(body);
      return { status: 404, body: { error: 'not here' } };
    }
    if (path === `/api/printers/${MITTENS}/bed-measurements`) {
      asked.push(query);
      if (items === null) return { status: 500, body: { error: 'boom' } };
      const since = Date.parse(query.get('since') ?? '');
      return {
        status: 200,
        body: { items: items.filter((item) => Date.parse(item.startedAt) >= since) },
      };
    }
    return { status: 404, body: { error: 'not here' } };
  });
  return { fetch, asked, saved };
}

/** The chart and the table sit in a dialog behind "History and chart". */
async function openHistory(name = 'History and chart') {
  await userEvent.setup().click(await screen.findByRole('button', { name }));
}

afterEach(() => activateLocale('en'));

describe('bed level panel', () => {
  it('draws the controlled series as joined filled points and the quick one as hollow points', async () => {
    const { fetch } = serve(history);
    renderInApp(<BedLevelPanel printer={checked()} />, { clock, fetch });
    await openHistory();
    await screen.findByRole('table');
    const svg = document.querySelector('[data-series]')?.closest('svg');
    const controlled = svg?.querySelector('[data-series="controlled"]');
    expect(controlled?.querySelectorAll('circle')).toHaveLength(3);
    expect(controlled?.querySelector('path[data-line="controlled"]')).not.toBeNull();
    const quickSeries = svg?.querySelector('[data-series="quick"]');
    expect(quickSeries?.querySelectorAll('circle')).toHaveLength(6);
    expect(quickSeries?.querySelector('path')).toBeNull();
    // Marks differ by more than colour: filled against hollow.
    expect(controlled?.querySelector('circle')?.getAttribute('data-mark')).toBe('filled');
    expect(quickSeries?.querySelector('circle')?.getAttribute('data-mark')).toBe('hollow');
  });

  it('draws one dashed, labelled limit line for each series', async () => {
    const { fetch } = serve(history);
    renderInApp(<BedLevelPanel printer={checked()} />, { clock, fetch });
    await openHistory();
    await screen.findByRole('table');
    const limits = document.querySelectorAll('svg line[data-limit]');
    expect([...limits].map((line) => line.getAttribute('data-limit'))).toEqual([
      'controlled',
      'quick',
    ]);
    for (const line of limits) expect(line.getAttribute('stroke-dasharray')).not.toBeNull();
    const svgText =
      document.querySelector('svg line[data-limit]')?.closest('svg')?.textContent ?? '';
    expect(svgText).toContain('Limit 0.5 mm');
    expect(svgText).toContain('Quick limit 1 mm');
  });

  it('puts the limit labels at the old end of the lines, clear of the newest points', async () => {
    const { fetch } = serve(history);
    renderInApp(<BedLevelPanel printer={checked()} />, { clock, fetch });
    await openHistory();
    await screen.findByRole('table');
    const plotLeft = Number(document.querySelector('svg line[data-limit]')?.getAttribute('x1'));
    const labels = [...document.querySelectorAll('svg text[data-limit-label]')];
    expect(labels).toHaveLength(2);
    for (const label of labels) {
      expect(label.getAttribute('text-anchor')).toBe('start');
      expect(Number(label.getAttribute('x'))).toBeGreaterThan(plotLeft);
      expect(Number(label.getAttribute('x'))).toBeLessThan(plotLeft + 10);
    }
  });

  it('names the marks in a key, so colour is not the only cue', async () => {
    const { fetch } = serve(history);
    renderInApp(<BedLevelPanel printer={checked()} />, { clock, fetch });
    await openHistory();
    await screen.findByRole('table');
    const key = screen.getByRole('list', { name: 'Chart key' });
    expect(
      within(key)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      'Controlled measurement: filled points, joined',
      'Quick mesh: hollow points',
      'Dashed line: limit',
    ]);
  });

  it('shows the latest values against their limits', async () => {
    const { fetch } = serve(history);
    renderInApp(<BedLevelPanel printer={checked()} />, { clock, fetch });
    const controlled = await screen.findByRole('group', { name: 'Controlled measurement' });
    expect(controlled).toHaveTextContent('0.21 mm');
    expect(controlled).toHaveTextContent('Limit 0.5 mm');
    expect(controlled).not.toHaveTextContent('Over the limit');
    const quickMesh = screen.getByRole('group', { name: 'Quick mesh' });
    expect(quickMesh).toHaveTextContent('0.20 mm');
    expect(quickMesh).toHaveTextContent('Limit 1 mm');
  });

  it('says in words when the latest value is over its limit, from the latest numbers', async () => {
    const { fetch } = serve(history);
    const view = checked({
      latest: {
        controlled: { at: '2026-10-20T10:00:00.000Z', deviationMm: 0.67, limitMm: 0.5 },
        quick: null,
      },
    });
    renderInApp(<BedLevelPanel printer={view} />, { clock, fetch });
    const controlled = await screen.findByRole('group', { name: 'Controlled measurement' });
    expect(controlled).toHaveTextContent('0.67 mm');
    expect(controlled).toHaveTextContent('Over the limit');
    expect(screen.getByRole('group', { name: 'Quick mesh' })).toHaveTextContent(
      'No measurement yet',
    );
  });

  it('lists the numbers in a table, newest first', async () => {
    const { fetch } = serve(history);
    renderInApp(<BedLevelPanel printer={checked()} />, { clock, fetch });
    await openHistory();
    const table = await screen.findByRole('table', {
      name: 'Bed deviation measurements, newest first',
    });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(9);
    const cells = (row: HTMLElement) =>
      within(row)
        .getAllByRole('cell')
        .map((cell) => cell.textContent);
    expect(cells(rows[0] as HTMLElement)).toEqual([
      'Controlled measurement',
      '0.21 mm',
      '0.5 mm',
      'Within the limit',
    ]);
    const text = table.textContent ?? '';
    for (const value of ['0.18 mm', '0.19 mm', '0.21 mm']) expect(text).toContain(value);
    expect(within(rows[8] as HTMLElement).getByRole('rowheader')).toHaveTextContent('Jul 30');
  });

  it('marks a row over its own limit in words', async () => {
    const { fetch } = serve([
      run({ startedAt: '2026-10-25T10:00:00.000Z', deviationMm: 0.67 }),
      ...history,
    ]);
    renderInApp(<BedLevelPanel printer={checked()} />, { clock, fetch });
    await openHistory();
    const table = await screen.findByRole('table');
    const [first] = within(table).getAllByRole('row').slice(1);
    expect(first).toHaveTextContent('0.67 mm');
    expect(first).toHaveTextContent('Over the limit');
  });

  it('shows the newest rows and the rest on request', async () => {
    const many = Array.from({ length: 15 }, (_, i) =>
      quick(`2026-10-${String(i + 1).padStart(2, '0')}T10:00:00.000Z`, 0.2),
    ).reverse();
    const { fetch } = serve(many);
    renderInApp(<BedLevelPanel printer={checked()} />, { clock, fetch });
    await openHistory();
    const table = await screen.findByRole('table');
    expect(within(table).getAllByRole('row')).toHaveLength(13);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Show all 15 measurements' }));
    expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(16);
  });

  it('lists failed and interrupted runs under the chart with their error, and does not draw them', async () => {
    const { fetch } = serve(history);
    renderInApp(<BedLevelPanel printer={checked()} />, { clock, fetch });
    await openHistory();
    await screen.findByRole('table');
    const list = screen.getByRole('list', { name: 'Runs that did not finish' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('Oct 5');
    expect(items[0]).toHaveTextContent('Controlled measurement');
    expect(items[0]).toHaveTextContent('Failed');
    expect(items[0]).toHaveTextContent('Probe triggered prematurely');
    expect(items[1]).toHaveTextContent('Quick mesh');
    expect(items[1]).toHaveTextContent('Interrupted');
    // Nine finished measurements are points; the two other runs are not.
    expect(document.querySelectorAll('[data-series] circle')).toHaveLength(9);
  });

  it('says under a finished measurement what went wrong after it', async () => {
    const error =
      'The mesh could not be put back, the measured mesh stays active: the printer is out of reach';
    const { fetch } = serve([
      run({ startedAt: '2026-10-20T10:00:00.000Z', deviationMm: 0.21, error }),
      run({ startedAt: '2026-10-10T10:00:00.000Z', deviationMm: 0.19 }),
    ]);
    renderInApp(<BedLevelPanel printer={checked()} />, { clock, fetch });
    await openHistory();
    const table = await screen.findByRole('table');
    expect(within(table).getByText(error)).toBeInTheDocument();
    expect(within(table).getAllByRole('rowheader')).toHaveLength(2);
    expect(screen.queryByText('Runs that did not finish')).toBeNull();
  });

  it('shows an empty state, with the range still to change, when nothing was measured', async () => {
    const { fetch } = serve([]);
    renderInApp(
      <BedLevelPanel printer={checked({ latest: { quick: null, controlled: null } })} />,
      {
        clock,
        fetch,
      },
    );
    await openHistory();
    expect(await screen.findByText(/No measurements yet/)).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByRole('radio', { name: '30 days' })).toBeInTheDocument();
  });

  it('asks for a year by default and for 30 days when the range changes', async () => {
    const { fetch, asked } = serve(history);
    renderInApp(<BedLevelPanel printer={checked()} />, { clock, fetch });
    await openHistory();
    await screen.findByRole('table');
    expect(screen.getByRole('radio', { name: '1 year' })).toBeChecked();
    expect(asked[0]?.get('since')).toBe('2025-10-26T23:43:00.000Z');
    await userEvent.setup().click(screen.getByRole('radio', { name: '30 days' }));
    await waitFor(() => expect(asked.at(-1)?.get('since')).toBe('2026-09-26T23:43:00.000Z'));
    // Nothing from before the window is left.
    await waitFor(() =>
      expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(5),
    );
  });

  it('says the period is empty when only the longer one has data', async () => {
    const { fetch } = serve([run({ startedAt: '2026-03-01T10:00:00.000Z' })]);
    renderInApp(<BedLevelPanel printer={checked()} />, { clock, fetch });
    await openHistory();
    await screen.findByRole('table');
    await userEvent.setup().click(screen.getByRole('radio', { name: '30 days' }));
    expect(await screen.findByText('No measurements in the last 30 days.')).toBeInTheDocument();
  });

  it('says when the history did not load', async () => {
    const { fetch } = serve(null);
    renderInApp(<BedLevelPanel printer={checked()} />, { clock, fetch });
    await openHistory();
    expect(await screen.findByText('Could not load the bed measurements.')).toBeInTheDocument();
  });

  it('is not shown while the check is off', () => {
    const { fetch, asked } = serve(history);
    const { container } = renderInApp(<BedLevelPanel printer={checked({ enabled: false })} />, {
      clock,
      fetch,
    });
    expect(container).toBeEmptyDOMElement();
    expect(asked).toHaveLength(0);
  });

  it.each([
    ['no_probe', 'This printer has no probe, so its bed cannot be measured.'],
    ['no_bed_mesh', 'This printer has no bed mesh set up, so its bed cannot be measured.'],
  ] as const)(
    'puts a note instead of the chart when the printer is %s',
    async (availability, note) => {
      const { fetch, asked } = serve(history);
      renderInApp(<BedLevelPanel printer={checked({ availability })} />, { clock, fetch });
      expect(await screen.findByText(note)).toBeInTheDocument();
      expect(screen.queryByRole('table')).toBeNull();
      expect(asked).toHaveLength(0);
    },
  );

  it('speaks Ukrainian', async () => {
    activateLocale('uk');
    const { fetch } = serve(history);
    renderInApp(<BedLevelPanel printer={checked()} />, { clock, fetch });
    expect(await screen.findByRole('region', { name: 'Рівень столу' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Контрольне вимірювання' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Швидка сітка' })).toBeInTheDocument();
    await openHistory('Історія й графік');
    await screen.findByRole('table', { name: 'Відхилення столу, від нових до старих' });
    expect(screen.getByRole('dialog', { name: 'Рівень столу Mittens' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: '30 днів' })).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Запуски, що не завершилися' })).toBeInTheDocument();
    expect(screen.getAllByText(/Межа 0,5 мм/).length).toBeGreaterThan(0);
  });

  it('draws the newest controlled mesh as cells with their heights, back row first', async () => {
    const { fetch } = serve(history, { controlled: mesh, quick: null });
    renderInApp(<BedLevelPanel printer={checked()} />, { clock, fetch });
    const table = await screen.findByRole('table', {
      name: 'Bed mesh in millimetres, back row first, each row from the left',
    });
    const rows = within(table).getAllByRole('row');
    expect(
      rows.map((row) =>
        within(row)
          .getAllByRole('cell')
          .map((cell) => cell.textContent),
      ),
    ).toEqual([
      ['+0.22', '+0.04', '+0.02'],
      ['-0.03', '-0.05', '+0.01'],
      ['-0.01', '-0.02', '0.00'],
    ]);
    expect(screen.getByText(/^Controlled measurement, Oct 20/)).toBeInTheDocument();
  });

  it('names the highest and the lowest point with their place on the bed', async () => {
    const { fetch } = serve(history, { controlled: mesh, quick: null });
    renderInApp(<BedLevelPanel printer={checked()} />, { clock, fetch });
    expect(await screen.findByText('+0.22 mm at X 20, Y 220')).toBeInTheDocument();
    expect(screen.getByText('-0.05 mm at X 120, Y 120')).toBeInTheDocument();
    expect(screen.getByText('3 × 3, bed 60 °C')).toBeInTheDocument();
  });

  it('shows the quick mesh when no controlled one was taken', async () => {
    const quickMesh = { ...mesh, kind: 'quick' as const, trigger: null };
    const { fetch } = serve(history, { controlled: null, quick: quickMesh });
    renderInApp(<BedLevelPanel printer={checked()} />, { clock, fetch });
    expect(await screen.findByText(/^Quick mesh, Oct 20/)).toBeInTheDocument();
  });

  it('turns to a surface on request, keeps the choice and turns it with the arrow keys', async () => {
    const { fetch, saved } = serve(history, { controlled: mesh, quick: null });
    const { container } = renderInApp(<BedLevelPanel printer={checked()} />, { clock, fetch });
    await screen.findByRole('table', { name: /^Bed mesh/ });
    const user = userEvent.setup();
    await user.click(screen.getByRole('radio', { name: '3D' }));
    const surface = await screen.findByRole('application', { name: /^Bed mesh as a surface/ });
    expect(saved).toEqual([{ bedMeshView: '3d' }]);
    expect(screen.queryByRole('table', { name: /^Bed mesh/ })).toBeNull();
    const first = () => container.querySelector('svg path:nth-of-type(2)')?.getAttribute('d');
    const before = first();
    surface.focus();
    await user.keyboard('{ArrowRight}');
    expect(first()).not.toBe(before);
  });

  it('says when there is no mesh yet, and when it did not load', async () => {
    const empty = serve(history);
    const { unmount } = renderInApp(<BedLevelPanel printer={checked()} />, {
      clock,
      fetch: empty.fetch,
    });
    expect(await screen.findByText(/^No mesh yet/)).toBeInTheDocument();
    unmount();
    const failed = serve(history, null);
    renderInApp(<BedLevelPanel printer={checked()} />, { clock, fetch: failed.fetch });
    expect(await screen.findByText('Could not load the bed mesh.')).toBeInTheDocument();
  });
});
