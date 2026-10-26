import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import type { Me, PrinterView } from '../../app/api.ts';
import { fakeFetch, me, printer, printing, visitPlan } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { FarmOverview } from './FarmOverview.tsx';

const clock = new FakeClock(new Date('2026-10-26T23:43:00Z'));

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const luna = printer({
  id: '00000000-0000-4000-8000-000000000011',
  name: 'Luna',
  grid: { x: 1, y: 1 },
  needsCheck: { reason: 'print_cancelled' },
});
const oreo = printer({
  id: '00000000-0000-4000-8000-000000000012',
  name: 'Oreo',
  grid: null,
  needsCheck: { reason: 'first_connection' },
});
const ginger = printer({
  id: '00000000-0000-4000-8000-000000000013',
  name: 'Ginger',
  grid: null,
  needsCheck: { reason: 'first_connection' },
});
const patches = printing({
  id: '00000000-0000-4000-8000-000000000014',
  name: 'Patches',
  grid: { x: 0, y: 0 },
});

function serve(user: Me, printers: PrinterView[]) {
  return fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/printers' && method === 'GET') return { status: 200, body: printers };
    if (path === '/api/visit') return { status: 200, body: visitPlan() };
    if (path === '/api/printers/needs-check/clear') {
      const ids = (body as { ids: string[] }).ids;
      return {
        status: 200,
        body: printers.filter((p) => ids.includes(p.id)).map((p) => ({ ...p, needsCheck: null })),
      };
    }
    if (method === 'PATCH' && path.startsWith('/api/printers/')) {
      const current = printers.find((p) => path.endsWith(p.id)) as PrinterView;
      return { status: 200, body: { ...current, ...(body as object) } };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

function renderFarm(fetch: typeof globalThis.fetch) {
  return render(
    <App fetch={fetch} clock={clock} history={createMemoryHistory({ initialEntries: ['/'] })} />,
  );
}

describe('farm overview', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('confirms the checks of the selected printers in one request', async () => {
    const fetch = serve(me(), [luna, oreo, ginger, patches]);
    renderFarm(fetch);
    const user = userEvent.setup();

    const waiting = await screen.findByRole('region', { name: /Waiting for you/ });
    await user.click(within(waiting).getByRole('checkbox', { name: 'Select Luna' }));
    await user.click(within(waiting).getByRole('checkbox', { name: 'Select Ginger' }));
    await user.click(within(waiting).getByRole('button', { name: 'Mark 2 as checked' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: '/api/printers/needs-check/clear',
        body: { ids: [ginger.id, luna.id] },
      }),
    );
    await waitFor(() =>
      expect(within(waiting).queryByRole('checkbox', { name: 'Select Luna' })).toBeNull(),
    );
    expect(within(waiting).getByRole('checkbox', { name: 'Select Oreo' })).not.toBeChecked();
  });

  it('confirms one printer on a phone without blocking the others, and refreshes the visit', async () => {
    const server = serve(me(), [luna, oreo, patches]);
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = input instanceof Request ? input : new Request(input, init);
        if (request.method === 'POST') await gate;
        return server(request);
      },
      { calls: server.calls },
    );
    renderFarm(fetch);
    const user = userEvent.setup();

    const waiting = await screen.findByRole('region', { name: /Waiting for you/ });
    const visits = () => fetch.calls.filter((call) => call.path === '/api/visit').length;
    await waitFor(() => expect(visits()).toBe(1));
    const lunaButton = within(waiting).getByRole('button', { name: 'Checked Luna, ready to run' });
    await user.click(lunaButton);
    expect(lunaButton).toHaveAttribute('data-pending', 'true');
    expect(
      within(waiting).getByRole('button', { name: 'Checked Oreo, ready to run' }),
    ).not.toHaveAttribute('data-pending');

    release();
    await waitFor(() =>
      expect(
        within(waiting).queryByRole('button', { name: 'Checked Luna, ready to run' }),
      ).toBeNull(),
    );
    await waitFor(() => expect(visits()).toBe(2));
  });

  it('selects every printer that needs a check at once', async () => {
    const fetch = serve(me(), [luna, oreo, ginger, patches]);
    renderFarm(fetch);
    const user = userEvent.setup();

    const waiting = await screen.findByRole('region', { name: /Waiting for you/ });
    await user.click(within(waiting).getByRole('checkbox', { name: 'Select all' }));
    expect(within(waiting).getByRole('button', { name: 'Mark 3 as checked' })).toBeEnabled();
  });

  it('hides the controls a viewer cannot use', async () => {
    renderFarm(
      serve(me({ roles: ['viewer'], permissions: ['printers.view'] }), [luna, oreo, patches]),
    );

    const waiting = await screen.findByRole('region', { name: /Waiting for you/ });
    expect(within(waiting).getByText('Luna')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: /checked/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add printer' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Set position/ })).toBeNull();
  });

  it('lists printers without a shelf position and lets a manager place one', async () => {
    const fetch = serve(
      me({
        roles: ['admin'],
        permissions: ['printers.view', 'printers.operate', 'printers.manage'],
      }),
      [luna, oreo, ginger, patches],
    );
    renderFarm(fetch);
    const user = userEvent.setup();

    const unplaced = await screen.findByRole('region', { name: /Not on the shelf yet/ });
    expect(within(unplaced).getByRole('article', { name: 'Oreo' })).toBeInTheDocument();
    expect(within(unplaced).queryByRole('article', { name: 'Luna' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Add printer' })).toBeInTheDocument();

    await user.click(within(unplaced).getByRole('button', { name: 'Set position for Oreo' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit Oreo' });
    await user.type(within(dialog).getByLabelText('Shelf position'), 'b3');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PATCH',
        path: `/api/printers/${oreo.id}`,
        body: { name: 'Oreo', tags: ['small-bed'], grid: { x: 2, y: 1 } },
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('refuses a shelf position it cannot read', async () => {
    const fetch = serve(
      me({ roles: ['admin'], permissions: ['printers.view', 'printers.manage'] }),
      [oreo],
    );
    renderFarm(fetch);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Set position for Oreo' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit Oreo' });
    await user.type(within(dialog).getByLabelText('Shelf position'), 'top shelf');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(await within(dialog).findByText(/like B3/)).toBeInTheDocument();
    expect(fetch.calls.some((call) => call.method === 'PATCH')).toBe(false);
  });

  it('dims the farm and says how old it is while the event stream is down', async () => {
    renderInApp(<FarmOverview />, {
      clock,
      fetch: serve(me(), [luna, patches]),
      live: { status: 'reconnecting', lastMessageAt: new Date('2026-10-26T23:40:00Z') },
    });
    const waiting = await screen.findByRole('region', { name: /Waiting for you/ });
    const regions = [
      await screen.findByRole('region', { name: 'Next visit' }),
      waiting,
      screen.getByRole('region', { name: /Printing now/ }),
      screen.getByRole('region', { name: /Shelf/ }),
    ];
    for (const region of regions) {
      const wrapper = region.closest('[data-stale]');
      expect(wrapper).toHaveAttribute('data-stale', 'true');
      expect(wrapper).toHaveTextContent('Last known at 23:40');
    }
  });

  it('shows the farm undimmed while the stream is live', async () => {
    renderInApp(<FarmOverview />, { clock, fetch: serve(me(), [luna, patches]) });
    await screen.findByRole('region', { name: /Waiting for you/ });
    expect(screen.queryByText(/Last known/)).toBeNull();
  });

  it('tells a user without printers.view that they have no access, without asking for printers', async () => {
    const fetch = serve(me({ roles: ['cat-sitter'], permissions: ['notifications.view'] }), [luna]);
    renderFarm(fetch);
    expect(await screen.findByText('You do not have access to printers.')).toBeInTheDocument();
    expect(fetch.calls.some((call) => call.path === '/api/printers')).toBe(false);
    expect(fetch.calls.some((call) => call.path === '/api/visit')).toBe(false);
  });

  it('gives up at once when the server refuses the printers', async () => {
    const refusing = fakeFetch((_method, path) =>
      path === '/api/auth/me'
        ? { status: 200, body: me() }
        : { status: 403, body: { error: 'Forbidden' } },
    );
    renderFarm(refusing);
    expect(await screen.findByText('You do not have access to printers.')).toBeInTheDocument();
    expect(refusing.calls.filter((call) => call.path === '/api/printers')).toHaveLength(1);
  });

  it('adds a printer through the dialog', async () => {
    const fetch = fakeFetch((method, path, body) => {
      if (path === '/api/auth/me')
        return { status: 200, body: me({ permissions: ['printers.view', 'printers.manage'] }) };
      if (path === '/api/printers' && method === 'GET') return { status: 200, body: [] };
      if (path === '/api/visit') return { status: 200, body: visitPlan() };
      if (path === '/api/printers' && method === 'POST')
        return { status: 201, body: printer({ name: (body as { name: string }).name }) };
      return { status: 404, body: { error: 'Not found' } };
    });
    renderFarm(fetch);
    const user = userEvent.setup();

    expect(await screen.findByText('No printers yet')).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'Add printer' })[0] as HTMLElement);
    const dialog = await screen.findByRole('dialog', { name: 'Add printer' });
    await user.type(within(dialog).getByLabelText('Name'), 'Whiskers');
    await user.type(within(dialog).getByLabelText('Moonraker URL'), 'http://whiskers.local:7125');
    await user.type(within(dialog).getByLabelText('Tags'), 'big-bed, 0.6-nozzle');
    await user.type(within(dialog).getByLabelText('Shelf position'), 'A2');
    await user.click(within(dialog).getByRole('button', { name: 'Add printer' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: '/api/printers',
        body: {
          name: 'Whiskers',
          baseUrl: 'http://whiskers.local:7125',
          apiKey: null,
          tags: ['big-bed', '0.6-nozzle'],
          grid: { x: 1, y: 0 },
        },
      }),
    );
  });
});
