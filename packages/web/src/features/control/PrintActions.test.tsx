import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { Me, PrinterView } from '../../app/api.ts';
import { fakeFetch, me, printer, printing, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { PrintActions } from './PrintActions.tsx';

const clock = new FakeClock(TEST_NOW);
const ID = printer().id;

const CONTROLLER = me({
  permissions: [
    ...me().permissions,
    'prints.start',
    'prints.pause',
    'prints.cancel',
    'printers.control',
    'printers.maintain',
  ],
});

function show(
  view: PrinterView,
  user: Me = CONTROLLER,
  onStart = vi.fn(),
  answer: (path: string) => { status: number; body?: unknown } = () => ({ status: 204 }),
) {
  const fetch = fakeFetch((method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (method === 'POST') return answer(path);
    return { status: 404 };
  });
  renderInApp(<PrintActions printer={view} onStart={onStart} />, { clock, fetch });
  return { fetch, onStart };
}

const posts = (fetch: ReturnType<typeof fakeFetch>, path: string) =>
  fetch.calls.filter((call) => call.method === 'POST' && call.path === path);

function paused(): PrinterView {
  const view = printing();
  return {
    ...view,
    snapshot: { ...view.snapshot, job: { ...view.snapshot.job, state: 'paused' } },
  };
}

describe('PrintActions', () => {
  it('offers the start on an idle printer, with the filament button and the stop', async () => {
    const { onStart } = show(printer());
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Print' }));
    expect(onStart).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Filament' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Emergency stop' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pause the print' })).not.toBeInTheDocument();
  });

  it('pauses a running print at once', async () => {
    const { fetch } = show(printing());
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Pause the print' }));
    await waitFor(() => expect(posts(fetch, `/api/printers/${ID}/pause`)).toHaveLength(1));
    expect(screen.queryByRole('button', { name: 'Print' })).not.toBeInTheDocument();
  });

  it('resumes a paused print', async () => {
    const { fetch } = show(paused());
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Resume the print' }));
    await waitFor(() => expect(posts(fetch, `/api/printers/${ID}/resume`)).toHaveLength(1));
  });

  it('asks before a cancel, and "Keep printing" sends nothing', async () => {
    const { fetch } = show(printing());
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Cancel the print' }));
    const dialog = await screen.findByRole('dialog', { name: 'Cancel the print on Mittens?' });
    expect(dialog).toHaveTextContent('The plate is lost.');
    await user.click(within(dialog).getByRole('button', { name: 'Keep printing' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(posts(fetch, `/api/printers/${ID}/cancel-print`)).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Cancel the print' }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel the print' }),
    );
    await waitFor(() => expect(posts(fetch, `/api/printers/${ID}/cancel-print`)).toHaveLength(1));
  });

  it('greys the filament items with the reason while printing', async () => {
    show(printing());
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Filament' }));
    const item = await screen.findByRole('menuitem', { name: 'Load filament…' });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('Printing: not available')).toBeInTheDocument();
  });

  it('greys the guided change on a printer without the macros, with the reason', async () => {
    const fetch = fakeFetch((_method, path) => {
      if (path === '/api/auth/me') return { status: 200, body: CONTROLLER };
      if (path === `/api/printers/${ID}/control`) {
        return { status: 200, body: { bindings: { load_filament: null, unload_filament: null } } };
      }
      return { status: 404 };
    });
    renderInApp(<PrintActions printer={printer()} />, { clock, fetch });
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Filament' }));
    expect(await screen.findByText(/set the load and unload macros/)).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Change filament…' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(screen.getByRole('menuitem', { name: 'Load filament…' })).not.toHaveAttribute(
      'aria-disabled',
    );
  });

  it('shows only the stop to someone who may operate but not control', async () => {
    show(printing(), me());
    expect(await screen.findByRole('button', { name: 'Emergency stop' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pause the print' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Filament' })).not.toBeInTheDocument();
  });

  it('closes the question when the cancel waits for Klipper', async () => {
    const waiting = {
      status: 202,
      body: { code: 'waiting_for_klipper', message: 'Klipper is still running a command' },
    };
    show(printing(), CONTROLLER, vi.fn(), () => waiting);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Cancel the print' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel the print' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('says why a pause did not go', async () => {
    show(printing(), CONTROLLER, vi.fn(), () => ({
      status: 409,
      body: { code: 'action_waiting', error: 'Klipper is still running a command' },
    }));
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Pause the print' }));
    expect(
      await screen.findByText(/Klipper is still running a command, and a pause or cancel waits/),
    ).toBeInTheDocument();
  });

  describe('while a cancel waits for Klipper (F188)', () => {
    const queued = () =>
      printing({ queuedAction: { action: 'cancel', since: TEST_NOW.toISOString() } });

    it('says so, keeps the stop and leaves out pause and cancel', async () => {
      show(queued());
      expect(
        await screen.findByText(/The cancel waits: Klipper is still running a command/),
      ).toBeInTheDocument();
      expect(await screen.findByRole('button', { name: 'Emergency stop' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Pause the print' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Cancel the print' })).not.toBeInTheDocument();
    });

    it('offers a firmware restart that may interrupt, after asking', async () => {
      const { fetch } = show(queued());
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: 'Restart firmware' }));
      const dialog = await screen.findByRole('dialog', { name: 'Restart firmware on Mittens?' });
      expect(dialog).toHaveTextContent('The print is lost');
      expect(posts(fetch, `/api/printers/${ID}/restart`)).toEqual([]);
      await user.click(within(dialog).getByRole('button', { name: 'Restart firmware' }));
      await waitFor(() =>
        expect(posts(fetch, `/api/printers/${ID}/restart`).map((call) => call.body)).toEqual([
          { kind: 'firmware', interrupt: true },
        ]),
      );
    });

    it('offers no restart on a kiosk, which may stop but not restart', async () => {
      show(queued(), { ...CONTROLLER, kiosk: { kind: 'touch', screenName: 'Hall' } } as Me);
      expect(await screen.findByRole('button', { name: 'Emergency stop' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Restart firmware' })).not.toBeInTheDocument();
    });

    it('offers no restart to someone who may not operate the printer', async () => {
      show(queued(), me({ permissions: ['printers.view', 'prints.cancel'] }));
      expect(await screen.findByText(/The cancel waits/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Restart firmware' })).not.toBeInTheDocument();
    });
  });
});
