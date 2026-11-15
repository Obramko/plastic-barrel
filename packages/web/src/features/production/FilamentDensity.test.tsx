import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import type { Me } from '../../app/api.ts';
import { fakeFetch, me, PRODUCTION_VIEWS, printer, TEST_NOW } from '../../test/fixtures.ts';

const clock = new FakeClock(TEST_NOW);

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const admin = me({
  username: 'tabby',
  permissions: ['printers.view', ...PRODUCTION_VIEWS, 'filaments.density'],
});
const operator = me({ username: 'tom', permissions: ['printers.view', ...PRODUCTION_VIEWS] });

const filament = (overrides: Record<string, unknown>) => ({
  id: '1',
  name: 'Whisker PLA Black',
  vendor: 'Furball',
  material: 'PLA',
  colourHex: '#1a1a1a',
  multiColourHexes: null,
  multiColourKind: null,
  density: 1.24,
  historyDensity: 1.305,
  spools: 3,
  discarded: 1,
  correctable: true,
  printers: [],
  ...overrides,
});

const FILAMENTS = [
  filament({}),
  filament({ id: '2', name: 'Catnip PLA Pink', spools: 1, discarded: 0, correctable: false }),
  filament({
    id: '3',
    name: 'Tabby PETG Grey',
    material: 'PETG',
    density: 1.27,
    historyDensity: null,
    spools: 0,
    discarded: 0,
    correctable: false,
  }),
];

function serve(
  user: Me,
  answer: { status: number; body?: unknown } | null = null,
  options: { filaments?: unknown[]; printers?: unknown[] } = {},
) {
  let filaments = structuredClone(options.filaments ?? FILAMENTS) as typeof FILAMENTS;
  const settings = {
    farm: { language: 'en', timeZone: 'UTC' },
    mine: {},
    effective: { language: 'en', timeZone: 'UTC' },
  };
  return fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/settings') return { status: 200, body: settings };
    if (path === '/api/printers') return { status: 200, body: options.printers ?? [] };
    if (['/api/notifications', '/api/places'].includes(path)) {
      return { status: 200, body: [] };
    }
    if (path === '/api/spoolman/filament-density') {
      return { status: 200, body: { spoolman: 'available', filaments } };
    }
    const correct = /^\/api\/spoolman\/filaments\/(\d+)\/density$/.exec(path);
    if (correct !== null && method === 'POST') {
      if (answer !== null) return answer;
      const density = (body as { density: number }).density;
      filaments = filaments.map((entry) =>
        entry.id === correct[1] ? { ...entry, density, correctable: false } : entry,
      );
      return { status: 200, body: filaments.find((entry) => entry.id === correct[1]) };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

function renderAt(fetch: typeof globalThis.fetch) {
  render(
    <App
      fetch={fetch}
      clock={clock}
      history={createMemoryHistory({ initialEntries: ['/filaments?section=density'] })}
    />,
  );
}

/** The text of each cell as a computer shows it: without the labels a phone puts before numbers. */
const cells = (row: HTMLElement) =>
  within(row)
    .getAllByRole('cell')
    .map((cell) => {
      const copy = cell.cloneNode(true) as HTMLElement;
      for (const label of copy.querySelectorAll('[aria-hidden="true"]')) label.remove();
      return copy.textContent;
    });

describe('filament density', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  it('lists each filament with its density in Spoolman, from history and the spools behind it', async () => {
    renderAt(serve(operator));
    const table = await screen.findByRole('table', { name: 'Density' });
    const [, black, pink, grey] = within(table).getAllByRole('row') as HTMLElement[];
    expect(cells(black as HTMLElement)).toEqual([
      'Whisker PLA BlackFurball · PLA',
      '1.24',
      '1.305+5.2%',
      '3 spools1 left out',
      '',
    ]);
    expect(cells(pink as HTMLElement)).toEqual([
      'Catnip PLA PinkFurball · PLA',
      '1.24',
      '1.305+5.2%',
      '1 spool',
      '',
    ]);
    expect(cells(grey as HTMLElement)[2]).toBe('—');
    expect(cells(grey as HTMLElement)[3]).toBe('0 spools');
    // Without filaments.density nobody is offered the write.
    expect(screen.queryByRole('button', { name: /^Correct/ })).toBeNull();
  });

  it('corrects a density after asking, only where the history offers it', async () => {
    const user = userEvent.setup();
    const fetch = serve(admin);
    renderAt(fetch);
    await screen.findByRole('table', { name: 'Density' });
    expect(screen.getAllByRole('button', { name: /^Correct/ })).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Correct Whisker PLA Black' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'Correct the density of Whisker PLA Black?',
    });
    expect(dialog).toHaveTextContent('1.305 g/cm³ instead of 1.24');
    expect(fetch.calls.filter((call) => call.method === 'POST')).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'Correct' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(fetch.calls.filter((call) => call.method === 'POST')).toEqual([
      { method: 'POST', path: '/api/spoolman/filaments/1/density', body: { density: 1.305 } },
    ]);
    expect(screen.queryByRole('button', { name: /^Correct/ })).toBeNull();
    const [, black] = screen.getAllByRole('row') as HTMLElement[];
    expect(cells(black as HTMLElement)[1]).toBe('1.305');
  });

  it('a refused correction stays in the dialog with the reason', async () => {
    const user = userEvent.setup();
    const refused = {
      status: 409,
      body: { code: 'density_changed', error: 'The used-up spools now give 1.3, not 1.305' },
    };
    renderAt(serve(admin, refused));
    await user.click(await screen.findByRole('button', { name: 'Correct Whisker PLA Black' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Correct' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/spools/);
  });

  it('lists the density on each printer under the history, printers by name', async () => {
    const whiskers = printer({ id: '00000000-0000-4000-8000-0000000000e1', name: 'Whiskers' });
    const tom = printer({ id: '00000000-0000-4000-8000-0000000000e2', name: 'Tom' });
    const black = filament({
      printers: [
        { printerId: whiskers.id, density: 1.271, spools: 3 },
        { printerId: tom.id, density: 1.241, spools: 2 },
        // A printer the farm no longer lists is left out.
        { printerId: '00000000-0000-4000-8000-0000000000e3', density: 1.3, spools: 2 },
      ],
    });
    renderAt(serve(operator, null, { filaments: [black], printers: [whiskers, tom] }));
    const table = await screen.findByRole('table', { name: 'Density' });
    const [, row] = within(table).getAllByRole('row') as HTMLElement[];
    const history = within(row as HTMLElement).getByRole('list', { name: 'On printers' });
    expect(
      within(history)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Tom: 1.241, 2 spools', 'Whiskers: 1.271, 3 spools']);
  });
});
