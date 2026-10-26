import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import type { Me, PrinterView } from '../../app/api.ts';
import { fakeFetch, me, printer, printing, visitPlan } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { PrinterDetail } from './PrinterDetail.tsx';

const clock = new FakeClock(new Date('2026-10-26T23:43:00Z'));

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const operator = me();
const viewer = me({ roles: ['viewer'], permissions: ['printers.view'] });
const manager = me({
  roles: ['admin'],
  permissions: ['notifications.view', 'printers.manage', 'printers.operate', 'printers.view'],
});

const luna = printer({
  id: '00000000-0000-4000-8000-000000000021',
  name: 'Luna',
  grid: { x: 1, y: 1 },
  tags: ['big-bed'],
});

/** A fake server holding one printer that changes as the requests say. */
function serve(user: Me, start: PrinterView) {
  let current = start;
  const fetch = fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/printers' && method === 'GET') return { status: 200, body: [current] };
    if (path === '/api/visit') return { status: 200, body: visitPlan() };
    if (path === '/api/notifications') return { status: 200, body: [] };
    if (path === `/api/printers/${current.id}/connection`) {
      return {
        status: 200,
        body: { adapter: 'moonraker', baseUrl: 'http://luna.local:7125', hasApiKey: true },
      };
    }
    if (method === 'PUT' && path === `/api/printers/${current.id}/mode`) {
      const mode = (body as { mode: PrinterView['mode'] }).mode;
      const leaving = current.mode === 'out_of_service' && mode !== 'out_of_service';
      current = {
        ...current,
        mode,
        needsCheck: leaving ? { reason: 'left_out_of_service' } : null,
      };
      return { status: 200, body: current };
    }
    if (path === '/api/printers/needs-check/clear') {
      current = { ...current, needsCheck: null };
      return { status: 200, body: [current] };
    }
    if (method === 'PATCH' && path === `/api/printers/${current.id}`) {
      current = { ...current, ...(body as Partial<PrinterView>) };
      return { status: 200, body: current };
    }
    if (method === 'DELETE' && path === `/api/printers/${current.id}`) return { status: 204 };
    return { status: 404, body: { error: 'No such printer' } };
  });
  return fetch;
}

function renderPrinter(fetch: typeof globalThis.fetch, id = luna.id) {
  const history = createMemoryHistory({ initialEntries: [`/printers/${id}`] });
  render(<App fetch={fetch} clock={clock} history={history} />);
  return history;
}

describe('printer page', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('changes the mode through the API and shows the new mode', async () => {
    const fetch = serve(operator, luna);
    renderPrinter(fetch);
    const user = userEvent.setup();

    const modes = await screen.findByRole('radiogroup', { name: 'Mode' });
    expect(within(modes).getByRole('radio', { name: 'Auto' })).toBeChecked();
    await user.click(within(modes).getByRole('radio', { name: 'Manual' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: `/api/printers/${luna.id}/mode`,
        body: { mode: 'manual' },
      }),
    );
    await waitFor(() => expect(within(modes).getByRole('radio', { name: 'Manual' })).toBeChecked());
  });

  it('says that leaving out of service needs a check, then takes the check', async () => {
    const fetch = serve(operator, { ...luna, mode: 'out_of_service' });
    renderPrinter(fetch);
    const user = userEvent.setup();

    const modes = await screen.findByRole('radiogroup', { name: 'Mode' });
    expect(screen.getByText(/needs a check before it runs again/)).toBeInTheDocument();
    await user.click(within(modes).getByRole('radio', { name: 'Auto' }));

    const check = await screen.findByRole('region', { name: 'Needs a check' });
    expect(check).toHaveTextContent('Back from out of service');
    await user.click(within(check).getByRole('button', { name: 'Checked, ready to run' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: '/api/printers/needs-check/clear',
        body: { ids: [luna.id] },
      }),
    );
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Needs a check' })).toBeNull());
  });

  it('shows the job, the heaters and the camera placeholder', async () => {
    const base = printing({ id: luna.id, name: luna.name, grid: luna.grid }, 72 * 60);
    renderPrinter(
      serve(operator, {
        ...base,
        snapshot: {
          ...base.snapshot,
          heaters: [
            {
              id: 'heater_bed',
              kind: 'bed',
              temperature: 59.6,
              target: 60,
              power: 0.42,
              maxPower: 1,
            },
            { id: 'extruder', kind: 'extruder', temperature: 31, target: 0, power: 0, maxPower: 1 },
          ],
        },
      }),
    );

    const job = await screen.findByRole('region', { name: 'Current job' });
    expect(job).toHaveTextContent('laser-mouse_x6.gcode');
    expect(job).toHaveTextContent('62%');
    expect(job).toHaveTextContent('00:55');
    expect(job).toHaveTextContent('1 h 12 min left');
    const heaters = screen.getByRole('region', { name: 'Heaters' });
    expect(heaters).toHaveTextContent('Bed');
    expect(heaters).toHaveTextContent('59.6 °C');
    expect(heaters).toHaveTextContent('target 60 °C');
    expect(heaters).toHaveTextContent('power 42%');
    expect(heaters).toHaveTextContent('Nozzle');
    expect(heaters).toHaveTextContent('off');
    expect(screen.getByRole('region', { name: 'Camera' })).toHaveTextContent(
      'Camera in a later version',
    );
  });

  it('dims the printer and says how old it is while the event stream is down', async () => {
    const base = printing({ id: luna.id, name: luna.name, grid: luna.grid }, 72 * 60);
    renderInApp(<PrinterDetail printerId={luna.id} />, {
      clock,
      fetch: serve(operator, { ...base, needsCheck: { reason: 'print_cancelled' } }),
      live: { status: 'offline', lastMessageAt: new Date('2026-10-26T23:40:00Z') },
    });
    const job = await screen.findByRole('region', { name: 'Current job' });
    for (const region of [job, screen.getByRole('region', { name: 'Needs a check' })]) {
      const wrapper = region.closest('[data-stale]');
      expect(wrapper).toHaveAttribute('data-stale', 'true');
      expect(wrapper).toHaveTextContent('Last known at 23:40');
    }
    // The state in the header and the job state in the panel.
    for (const state of screen.getAllByText('Printing')) {
      expect(state.closest('[data-stale]')).toHaveAttribute('data-stale', 'true');
    }
  });

  it('shows a viewer the printer without controls or the address', async () => {
    const fetch = serve(viewer, { ...luna, needsCheck: { reason: 'print_cancelled' } });
    renderPrinter(fetch);

    expect(await screen.findByRole('heading', { level: 1, name: 'Luna' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Needs a check' })).toHaveTextContent(
      'Print cancelled',
    );
    expect(screen.queryByRole('radiogroup', { name: 'Mode' })).toBeNull();
    expect(screen.getByText('Auto')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Checked/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(screen.queryByText('http://luna.local:7125')).toBeNull();
    expect(fetch.calls.some((call) => call.path.endsWith('/connection'))).toBe(false);
  });

  it('lets a manager change the address without resending the key', async () => {
    const fetch = serve(manager, luna);
    renderPrinter(fetch);
    const user = userEvent.setup();

    expect(await screen.findByText('http://luna.local:7125')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit Luna' });
    const url = within(dialog).getByLabelText('Moonraker URL');
    expect(url).toHaveValue('http://luna.local:7125');
    await user.clear(url);
    await user.type(url, 'http://luna.local:7126');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PATCH',
        path: `/api/printers/${luna.id}`,
        body: {
          name: 'Luna',
          tags: ['big-bed'],
          grid: { x: 1, y: 1 },
          baseUrl: 'http://luna.local:7126',
        },
      }),
    );
  });

  it('replaces or removes the API key only when asked', async () => {
    const fetch = serve(manager, luna);
    renderPrinter(fetch);
    const user = userEvent.setup();

    await screen.findByText('http://luna.local:7125');
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    let dialog = await screen.findByRole('dialog', { name: 'Edit Luna' });
    await user.type(within(dialog).getByLabelText('New API key'), 'tuna-key');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    const lastPatch = () => fetch.calls.filter((call) => call.method === 'PATCH').at(-1)?.body;
    await waitFor(() => expect(lastPatch()).toMatchObject({ apiKey: 'tuna-key' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await user.click(screen.getByRole('button', { name: 'Edit' }));
    dialog = await screen.findByRole('dialog', { name: 'Edit Luna' });
    await user.click(within(dialog).getByRole('checkbox', { name: 'Remove the API key' }));
    expect(within(dialog).queryByLabelText('New API key')).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(lastPatch()).toMatchObject({ apiKey: null }));
  });

  it('deletes the printer after asking and goes back to the farm', async () => {
    const fetch = serve(manager, luna);
    const history = renderPrinter(fetch);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete Luna?' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete printer' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'DELETE',
        path: `/api/printers/${luna.id}`,
        body: undefined,
      }),
    );
    await waitFor(() => expect(history.location.pathname).toBe('/'));
  });

  it('tells a user without printers.view that they have no access', async () => {
    const fetch = serve(me({ roles: ['cat-sitter'], permissions: ['notifications.view'] }), luna);
    renderPrinter(fetch);
    expect(await screen.findByText('You do not have access to printers.')).toBeInTheDocument();
    expect(fetch.calls.some((call) => call.path === '/api/printers')).toBe(false);
  });

  it('says so when there is no such printer', async () => {
    renderPrinter(serve(operator, luna), '00000000-0000-4000-8000-000000000099');
    expect(await screen.findByText('There is no such printer.')).toBeInTheDocument();
  });
});
