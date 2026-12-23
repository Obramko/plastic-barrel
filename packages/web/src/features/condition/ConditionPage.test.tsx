import { DEFAULT_SETTINGS, FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { activateLocale } from '../../i18n/i18n.ts';
import { fakeFetch, me, printer, printerProfile } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { ConditionPage } from './ConditionPage.tsx';

const clock = new FakeClock(new Date('2026-11-15T12:00:00Z'));
const profile = printerProfile({ nozzleType: 'hardened steel' });

const luna = printer({
  id: '00000000-0000-4000-8000-0000000000a1',
  name: 'Luna',
  profileId: profile.id,
});
const ginger = printer({
  id: '00000000-0000-4000-8000-0000000000a2',
  name: 'Ginger',
  needsCheck: { reason: 'print_failed' },
});
const tiger = printer({
  id: '00000000-0000-4000-8000-0000000000a3',
  name: 'Tiger',
  bedLevel: {
    enabled: true,
    availability: 'available',
    limitMm: 0.2,
    quickLimitMm: 0.4,
    latest: {
      controlled: { at: '2026-11-14T21:19:00Z', deviationMm: 0.27, limitMm: 0.2 },
      quick: null,
    },
    running: null,
    overdueDays: null,
  },
});
const printers = [luna, ginger, tiger];

type Spool = NonNullable<PrinterView['spool']>;

/** A Spoolman spool, whose colour the API carries as the raw hex. */
const gingerOrange: Spool = {
  id: '42',
  filamentId: 'ginger',
  material: 'PETG',
  colour: 'E07020',
  remainingG: 640,
  spoolmanG: 640,
  correction: null,
  initialG: 1000,
  source: 'spoolman',
  filamentName: null,
  vendor: null,
  multiColourHexes: null,
  multiColourKind: null,
  comment: null,
};
/** A Spoolman spool whose filament has no named colour on the farm. */
const unnamed: Spool = {
  id: '43',
  filamentId: 'plain',
  material: 'PLA',
  colour: '000000',
  remainingG: 210,
  spoolmanG: 210,
  correction: null,
  initialG: 1000,
  source: 'spoolman',
  filamentName: null,
  vendor: null,
  multiColourHexes: null,
  multiColourKind: null,
  comment: null,
};
/** A spool typed in by hand on a farm without Spoolman. */
const cream: Spool = {
  id: null,
  filamentId: null,
  material: 'ASA',
  colour: 'Cream',
  remainingG: 880,
  spoolmanG: null,
  correction: null,
  initialG: 1000,
  source: 'manual',
  filamentName: null,
  vendor: null,
  multiColourHexes: null,
  multiColourKind: null,
  comment: null,
};
const withSpools = [
  { ...luna, spool: gingerOrange },
  { ...ginger, spool: cream },
  { ...tiger, spool: unnamed },
];

function stats(printerId: string, fields = {}) {
  return {
    printerId,
    ended: 0,
    failed: 0,
    parts: 0,
    rejected: 0,
    prints: 0,
    printedS: 0,
    filamentMm: 0,
    lastCheckedAt: null,
    configChangedAt: null,
    time: { periodS: 0, printingS: 0, waitingS: 0, unavailableS: 0, idleS: 0 },
    bed: { measureS: null, firstMm: null, lastMm: null },
    ...fields,
  };
}

function stubDevice(device: 'computer' | 'phone') {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: device === 'computer',
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
}

function serve(list: PrinterView[] = printers, saved: Record<string, unknown> = {}) {
  let mine: Record<string, unknown> = saved;
  const asked: string[] = [];
  const body = () => ({
    farm: DEFAULT_SETTINGS,
    mine,
    effective: { ...DEFAULT_SETTINGS, ...mine },
  });
  const fetch = fakeFetch((method, path, sent, query) => {
    if (path === '/api/auth/me') return { status: 200, body: me() };
    if (path === '/api/printers') return { status: 200, body: list };
    if (path === '/api/printer-profiles') return { status: 200, body: [profile] };
    if (path === '/api/settings') return { status: 200, body: body() };
    if (method === 'PUT' && path === '/api/settings/mine') {
      mine = { ...mine, ...(sent as Record<string, unknown>) };
      return { status: 200, body: body() };
    }
    if (path === '/api/printer-stats') {
      const days = query.get('days') ?? '30';
      asked.push(days);
      return {
        status: 200,
        body: {
          days: Number(days),
          items: [
            stats(luna.id, {
              ended: 40,
              failed: 1,
              parts: 300,
              rejected: 3,
              prints: 380,
              printedS: 1412 * 3600,
              bed: { measureS: 250, firstMm: 0.21, lastMm: 0.12 },
            }),
            stats(tiger.id, {
              ...(days === '7'
                ? { ended: 5, failed: 0, parts: 40, rejected: 0 }
                : { ended: 41, failed: 4, parts: 333, rejected: 23 }),
              bed: { measureS: 3725, firstMm: 0.2, lastMm: 0.27 },
              time: {
                periodS: 720 * 3600,
                printingS: 418 * 3600,
                waitingS: 86 * 3600,
                unavailableS: 58 * 3600,
                idleS: 158 * 3600,
              },
            }),
          ],
        },
      };
    }
    if (path === '/api/named-colours') {
      return {
        status: 200,
        body: [
          {
            id: '00000000-0000-4000-8000-0000000000c1',
            name: 'Ginger orange',
            hex: '#e07020',
            filamentIds: ['ginger'],
          },
        ],
      };
    }
    if (path.endsWith('/bed-measurements/latest'))
      return { status: 200, body: { controlled: null, quick: null } };
    return { status: 404, body: { error: 'not here' } };
  });
  return { fetch, asked };
}

const rowNames = (table: HTMLElement) =>
  within(table)
    .getAllByRole('row')
    .slice(1)
    .map((row) => within(row).getAllByRole('button')[0]?.textContent);

beforeEach(() => stubDevice('computer'));
afterEach(() => {
  vi.unstubAllGlobals();
  activateLocale('en');
});

describe('printer condition page', () => {
  it('lists every printer, the worst first, in the default columns', async () => {
    renderInApp(<ConditionPage />, { clock, fetch: serve().fetch });
    const table = await screen.findByRole('table', { name: 'Printer condition' });
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((header) => header.textContent),
    ).toEqual([
      'Printer',
      'State: worst first',
      'Warnings',
      'Bed level',
      'Spool',
      'Rejects',
      'Failed prints',
      'Time in the period',
    ]);
    await waitFor(() => expect(rowNames(table)).toEqual(['Ginger', 'Tiger', 'Luna']));
    const tigerRow = within(table).getByRole('row', { name: /Tiger/ });
    expect(tigerRow).toHaveTextContent('0.27 mm');
    expect(tigerRow).toHaveTextContent('6.9 %');
    expect(tigerRow).toHaveTextContent('4 of 41');
    // Idle with the waits for a person: 244 hours of 720.
    expect(tigerRow).toHaveTextContent('34 %');
    expect(
      within(tigerRow).getByRole('img', {
        name: 'Printing 58.1 %, waiting for a person 11.9 %, idle 21.9 %, unavailable 8.1 %',
      }),
    ).toBeInTheDocument();
    // A printer with no time counted has no bar.
    expect(within(table).getByRole('row', { name: /^Ginger/ })).not.toHaveTextContent('%');
    expect(screen.getByText('3 printers, 2 need attention')).toBeInTheDocument();
    // A column left out of the table still shows in the printer's panel.
    await userEvent.setup().click(within(table).getByRole('button', { name: 'Luna' }));
    expect(await screen.findByRole('complementary', { name: 'Luna' })).toHaveTextContent(
      '0.4 mm, hardened steel',
    );
  });

  it('shows only the printers that need attention on request', async () => {
    renderInApp(<ConditionPage />, { clock, fetch: serve().fetch });
    const table = await screen.findByRole('table', { name: 'Printer condition' });
    await userEvent.setup().click(screen.getByRole('radio', { name: 'Need attention (2)' }));
    await waitFor(() => expect(rowNames(table)).toEqual(['Ginger', 'Tiger']));
  });

  it('counts the runs of another period on request', async () => {
    const { fetch, asked } = serve();
    renderInApp(<ConditionPage />, { clock, fetch });
    const table = await screen.findByRole('table', { name: 'Printer condition' });
    await waitFor(() =>
      expect(within(table).getByRole('row', { name: /Tiger/ })).toHaveTextContent('6.9 %'),
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Period/ }));
    await user.click(await screen.findByRole('option', { name: '7 days' }));
    await waitFor(() => expect(asked).toContain('7'));
    await waitFor(() =>
      expect(within(table).getByRole('row', { name: /Tiger/ })).toHaveTextContent('0.0 %'),
    );
  });

  it('sorts by any column and keeps the sort as my own', async () => {
    const { fetch } = serve();
    renderInApp(<ConditionPage />, { clock, fetch });
    const table = await screen.findByRole('table', { name: 'Printer condition' });
    await waitFor(() => expect(rowNames(table)).toEqual(['Ginger', 'Tiger', 'Luna']));
    const rejects = within(table).getByRole('columnheader', { name: 'Rejects' });
    await userEvent.setup().click(within(rejects).getByRole('button'));
    expect(rejects).toHaveAttribute('aria-sort', 'ascending');
    await waitFor(() => expect(rowNames(table)).toEqual(['Tiger', 'Luna', 'Ginger']));
    expect(fetch.calls).toContainEqual({
      method: 'PUT',
      path: '/api/settings/mine',
      body: { conditionSort: 'rejects:asc' },
    });
  });

  it('adds a column from the menu and keeps the choice as my own', async () => {
    const { fetch } = serve();
    renderInApp(<ConditionPage />, { clock, fetch });
    await screen.findByRole('table', { name: 'Printer condition' });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Columns (7)' }));
    const menu = await screen.findByRole('dialog', { name: 'Table columns' });
    expect(within(menu).getByRole('checkbox', { name: /^State/ })).toBeDisabled();
    await user.click(within(menu).getByRole('checkbox', { name: /^Print hours/ }));
    expect(fetch.calls).toContainEqual({
      method: 'PUT',
      path: '/api/settings/mine',
      body: { conditionColumns: 'state,warnings,bed,spool,rejects,failed,time,hours' },
    });
    await user.keyboard('{Escape}');
    expect(await screen.findByRole('columnheader', { name: 'Print hours' })).toBeInTheDocument();
    expect(screen.getByRole('row', { name: /Luna/ })).toHaveTextContent('1,412 h');
  });

  it('shows how long a bed measurement takes and how far the bed drifted in the period', async () => {
    const { fetch } = serve(printers, { conditionColumns: 'state,bedTime,bedDrift' });
    renderInApp(<ConditionPage />, { clock, fetch });
    const table = await screen.findByRole('table', { name: 'Printer condition' });
    expect(
      within(table).getByRole('columnheader', { name: 'Bed measurement' }),
    ).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: 'Bed drift' })).toBeInTheDocument();
    await waitFor(() =>
      expect(within(table).getByRole('row', { name: /Tiger/ })).toHaveTextContent('1 hr 2 min 5 s'),
    );
    expect(within(table).getByRole('row', { name: /Tiger/ })).toHaveTextContent('+0.07 mm');
    expect(within(table).getByRole('row', { name: /Luna/ })).toHaveTextContent('4 min 10 s');
    expect(within(table).getByRole('row', { name: /Luna/ })).toHaveTextContent('−0.09 mm');
    expect(within(table).getByRole('row', { name: /Ginger/ })).toHaveTextContent('——');
  });

  it('opens a printer’s condition beside the list, with the way to its page', async () => {
    renderInApp(<ConditionPage />, { clock, fetch: serve().fetch });
    const table = await screen.findByRole('table', { name: 'Printer condition' });
    await userEvent.setup().click(within(table).getByRole('button', { name: 'Tiger' }));
    const panel = await screen.findByRole('complementary', { name: 'Tiger' });
    expect(panel).toHaveTextContent('Print hours');
    expect(panel).toHaveTextContent('Time in 30 days');
    expect(panel).toHaveTextContent('Printing418 h');
    expect(panel).toHaveTextContent('Waiting for a person86 h');
    expect(panel).toHaveTextContent('Idle158 h');
    expect(panel).toHaveTextContent('Unavailable58 h');
    expect(within(panel).getByRole('link', { name: 'Printer page' })).toHaveAttribute(
      'href',
      `/printers/${tiger.id}`,
    );
    await userEvent.setup().click(within(panel).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('complementary', { name: 'Tiger' })).toBeNull();
  });

  it('lists cards on a phone and opens the details from the bottom', async () => {
    stubDevice('phone');
    renderInApp(<ConditionPage />, { clock, fetch: serve().fetch });
    const list = await screen.findByRole('list', { name: 'Printer condition' });
    await waitFor(() =>
      expect(within(list).getAllByRole('listitem')[1]).toHaveTextContent(/Tiger.*bed 0\.27 mm/),
    );
    await userEvent.setup().click(within(list).getByRole('button', { name: /Tiger/ }));
    expect(await screen.findByRole('dialog', { name: 'Tiger' })).toBeInTheDocument();
  });

  it('names a spool’s colour as the farm does, never by its code', async () => {
    renderInApp(<ConditionPage />, { clock, fetch: serve(withSpools).fetch });
    const table = await screen.findByRole('table', { name: 'Printer condition' });
    await waitFor(() =>
      expect(within(table).getByRole('row', { name: /Luna/ })).toHaveTextContent(
        'PETG, Ginger orange640 g',
      ),
    );
    expect(within(table).getByRole('row', { name: /^Ginger/ })).toHaveTextContent(
      'ASA, Cream880 g',
    );
    expect(within(table).getByRole('row', { name: /Tiger/ })).toHaveTextContent('PLA210 g');
    expect(table).not.toHaveTextContent(/E07020|000000/);
    await userEvent.setup().click(within(table).getByRole('button', { name: 'Luna' }));
    const panel = await screen.findByRole('complementary', { name: 'Luna' });
    expect(panel).toHaveTextContent('PETG, Ginger orange');
  });

  it('shows the filament sensor as its mark, the empty ones first', async () => {
    const seen = (view: PrinterView, filamentDetected: boolean): PrinterView => ({
      ...view,
      snapshot: {
        ...view.snapshot,
        filamentSensors: [{ name: 'runout', kind: 'switch', enabled: true, filamentDetected }],
      },
    });
    const { fetch } = serve([seen(luna, true), seen(ginger, false), tiger], {
      conditionColumns: 'state,sensor',
      conditionSort: 'sensor:asc',
    });
    renderInApp(<ConditionPage />, { clock, fetch });
    const table = await screen.findByRole('table', { name: 'Printer condition' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(within(rows[0] as HTMLElement).getByTitle(/^No filament/)).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByTitle('Filament present')).toBeInTheDocument();
    expect(rows[2]).toHaveTextContent('—');
  });

  it('names a spool’s colour on a phone’s card', async () => {
    stubDevice('phone');
    renderInApp(<ConditionPage />, { clock, fetch: serve(withSpools).fetch });
    const list = await screen.findByRole('list', { name: 'Printer condition' });
    await waitFor(() => expect(list).toHaveTextContent('PETG, Ginger orange 640 g'));
    expect(list).toHaveTextContent('ASA, Cream 880 g');
    expect(list).toHaveTextContent('PLA 210 g');
    expect(list).not.toHaveTextContent(/E07020|000000/);
  });

  it('marks corrected grams on a phone’s card, with no button inside it', async () => {
    stubDevice('phone');
    const correction = { printerId: luna.id, printerName: 'Luna', share: 0.035 };
    const spool = { ...gingerOrange, remainingG: 16, spoolmanG: 118, correction };
    renderInApp(<ConditionPage />, { clock, fetch: serve([{ ...luna, spool }]).fetch });
    const mark = (await screen.findByText('Corrected weight')).parentElement;
    expect(mark?.title).toMatch(/^Corrected for this printer/);
    expect(mark?.closest('li')).toHaveTextContent('16 g');
    expect(screen.queryByRole('button', { name: 'Corrected weight' })).toBeNull();
  });

  it('says when no printer needs attention', async () => {
    renderInApp(<ConditionPage />, { clock, fetch: serve([luna]).fetch });
    await screen.findByRole('table', { name: 'Printer condition' });
    await userEvent.setup().click(screen.getByRole('radio', { name: 'Need attention (0)' }));
    expect(await screen.findByText('No printer needs attention.')).toBeInTheDocument();
  });

  it('speaks Ukrainian', async () => {
    activateLocale('uk');
    renderInApp(<ConditionPage />, { clock, fetch: serve().fetch });
    expect(await screen.findByRole('heading', { name: 'Стан принтерів' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Стан: найгірші спершу' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Потребують уваги (2)' })).toBeInTheDocument();
  });

  it('opens the first printer of the table beside it on a computer', async () => {
    renderInApp(<ConditionPage />, { clock, fetch: serve().fetch });
    const table = await screen.findByRole('table', { name: 'Printer condition' });
    await waitFor(() => expect(rowNames(table)).toEqual(['Ginger', 'Tiger', 'Luna']));
    expect(await screen.findByRole('complementary', { name: 'Ginger' })).toBeInTheDocument();
    expect(within(table).getByRole('button', { name: 'Ginger' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('opens the printer the address names instead of the first', async () => {
    renderInApp(<ConditionPage printerId={luna.id} />, { clock, fetch: serve().fetch });
    expect(await screen.findByRole('complementary', { name: 'Luna' })).toBeInTheDocument();
    expect(screen.queryByRole('complementary', { name: 'Ginger' })).toBeNull();
  });

  it('keeps a phone’s details closed until a card is tapped', async () => {
    stubDevice('phone');
    renderInApp(<ConditionPage printerId={luna.id} />, { clock, fetch: serve().fetch });
    const list = await screen.findByRole('list', { name: 'Printer condition' });
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(3));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('moves the panel through the table with the arrow keys, round at both ends', async () => {
    renderInApp(<ConditionPage />, { clock, fetch: serve().fetch });
    const table = await screen.findByRole('table', { name: 'Printer condition' });
    await waitFor(() => expect(rowNames(table)).toEqual(['Ginger', 'Tiger', 'Luna']));
    await screen.findByRole('complementary', { name: 'Ginger' });
    const user = userEvent.setup();
    await user.keyboard('{ArrowDown}');
    expect(await screen.findByRole('complementary', { name: 'Tiger' })).toBeInTheDocument();
    expect(within(table).getByRole('button', { name: 'Tiger' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await user.keyboard('{ArrowDown}');
    expect(await screen.findByRole('complementary', { name: 'Luna' })).toBeInTheDocument();
    await user.keyboard('{ArrowDown}');
    expect(await screen.findByRole('complementary', { name: 'Ginger' })).toBeInTheDocument();
    await user.keyboard('{ArrowUp}');
    expect(await screen.findByRole('complementary', { name: 'Luna' })).toBeInTheDocument();
  });

  it('follows the table’s sort and filter with the arrow keys', async () => {
    renderInApp(<ConditionPage />, { clock, fetch: serve().fetch });
    const table = await screen.findByRole('table', { name: 'Printer condition' });
    await waitFor(() => expect(rowNames(table)).toEqual(['Ginger', 'Tiger', 'Luna']));
    const user = userEvent.setup();
    await user.click(screen.getByRole('radio', { name: 'Need attention (2)' }));
    await waitFor(() => expect(rowNames(table)).toEqual(['Ginger', 'Tiger']));
    await user.click(within(table).getByRole('button', { name: 'Tiger' }));
    await screen.findByRole('complementary', { name: 'Tiger' });
    await user.keyboard('{ArrowDown}');
    expect(await screen.findByRole('complementary', { name: 'Ginger' })).toBeInTheDocument();
  });

  it('moves focus with the panel when it is on a printer in the table', async () => {
    renderInApp(<ConditionPage />, { clock, fetch: serve().fetch });
    const table = await screen.findByRole('table', { name: 'Printer condition' });
    await waitFor(() => expect(rowNames(table)).toEqual(['Ginger', 'Tiger', 'Luna']));
    const user = userEvent.setup();
    await user.click(within(table).getByRole('button', { name: 'Tiger' }));
    await user.keyboard('{ArrowDown}');
    await screen.findByRole('complementary', { name: 'Luna' });
    expect(within(table).getByRole('button', { name: 'Luna' })).toHaveFocus();
  });

  it('leaves the arrow keys to a text field and to the columns menu', async () => {
    renderInApp(
      <>
        <input aria-label="Cat’s name" />
        <ConditionPage />
      </>,
      { clock, fetch: serve().fetch },
    );
    const table = await screen.findByRole('table', { name: 'Printer condition' });
    await waitFor(() => expect(rowNames(table)).toEqual(['Ginger', 'Tiger', 'Luna']));
    await screen.findByRole('complementary', { name: 'Ginger' });
    const user = userEvent.setup();
    await user.click(screen.getByRole('textbox', { name: 'Cat’s name' }));
    await user.keyboard('{ArrowDown}');
    await user.click(screen.getByRole('button', { name: 'Columns (7)' }));
    const menu = await screen.findByRole('dialog', { name: 'Table columns' });
    within(menu)
      .getByRole('checkbox', { name: /^Print hours/ })
      .focus();
    await user.keyboard('{ArrowDown}');
    await user.keyboard('{ArrowUp}');
    expect(screen.getByRole('complementary', { name: 'Ginger' })).toBeInTheDocument();
  });

  it('leaves the arrow keys alone on a phone', async () => {
    stubDevice('phone');
    renderInApp(<ConditionPage />, { clock, fetch: serve().fetch });
    const list = await screen.findByRole('list', { name: 'Printer condition' });
    const user = userEvent.setup();
    await user.click(within(list).getByRole('button', { name: /Tiger/ }));
    await screen.findByRole('dialog', { name: 'Tiger' });
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('dialog', { name: 'Tiger' })).toBeInTheDocument();
  });
});
