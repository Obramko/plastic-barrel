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

function show(view: PrinterView, user: Me = CONTROLLER, onStart = vi.fn()) {
  const fetch = fakeFetch((method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (method === 'POST') return { status: 204 };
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

  it('shows only the stop to someone who may operate but not control', async () => {
    show(printing(), me());
    expect(await screen.findByRole('button', { name: 'Emergency stop' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pause the print' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Filament' })).not.toBeInTheDocument();
  });
});
