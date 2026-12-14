import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import { activateLocale } from '../../i18n/i18n.ts';
import {
  archivedPrinter,
  BISCUIT_ID,
  MITTENS_ID,
  PUMPKIN_ID,
  serveArchive,
} from '../../test/archive.ts';
import { me, notification, TEST_NOW } from '../../test/fixtures.ts';

const clock = new FakeClock(TEST_NOW);

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const viewer = me({ permissions: ['notifications.view', 'printers.view'] });
const manager = me({ permissions: ['notifications.view', 'printers.view', 'printers.manage'] });

const biscuit = archivedPrinter({
  id: BISCUIT_ID,
  name: 'Biscuit',
  modelName: 'Calico Mini',
  archivedAt: '2026-10-14T09:00:00.000Z',
  archivedFrom: { placeName: 'table by the window', row: 0, column: 0, locationName: 'Home' },
});
const pumpkin = archivedPrinter({
  id: PUMPKIN_ID,
  name: 'Pumpkin',
  modelName: null,
  archivedAt: '2026-09-02T09:00:00.000Z',
  archivedFrom: null,
});

function renderAt(fetch: typeof globalThis.fetch, path: string) {
  const history = createMemoryHistory({ initialEntries: [path] });
  render(<App fetch={fetch} clock={clock} history={history} />);
  return history;
}

describe('the archive', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    activateLocale('en');
  });

  it('shows an Archive (N) link on Edit farm that leads to the archive', async () => {
    renderAt(
      serveArchive(manager, { archive: [archivedPrinter(), biscuit, pumpkin] }),
      '/farm/edit',
    );
    const user = userEvent.setup();
    // The shell and the page load on demand; the first test of the file also compiles them.
    const link = await screen.findByRole('link', { name: 'Archive (3)' }, { timeout: 10_000 });
    await user.click(link);
    expect(await screen.findByRole('heading', { level: 1, name: 'Archive' })).toBeInTheDocument();
    // The way back leads where the archive was opened from.
    expect(screen.getByRole('link', { name: 'Edit farm' })).toHaveAttribute('href', '/farm/edit');
  });

  it('the farm page has no Archive link: the archive is part of setting up the farm', async () => {
    renderAt(serveArchive(manager, { archive: [archivedPrinter(), biscuit, pumpkin] }), '/');
    expect(await screen.findByText('1 printer, 1 online')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Archive/ })).toBeNull();
  });

  it('the Archive (N) link is hidden when nothing is archived', async () => {
    const fetch = serveArchive(manager, { archive: [] });
    renderAt(fetch, '/farm/edit');
    expect(await screen.findByRole('heading', { level: 1, name: 'Edit farm' })).toBeInTheDocument();
    await waitFor(() =>
      expect(fetch.calls.some((call) => call.path === '/api/archive/printers')).toBe(true),
    );
    expect(screen.queryByRole('link', { name: /Archive/ })).toBeNull();
  });

  it('hides the link when the archive list cannot be read', async () => {
    const fetch = serveArchive(manager, { listStatus: 500 });
    renderAt(fetch, '/farm/edit');
    expect(await screen.findByRole('heading', { level: 1, name: 'Edit farm' })).toBeInTheDocument();
    await waitFor(() =>
      expect(fetch.calls.some((call) => call.path === '/api/archive/printers')).toBe(true),
    );
    expect(screen.queryByRole('link', { name: /Archive/ })).toBeNull();
  });

  it('rows show name, model, archive date and the "was in" text, newest first', async () => {
    renderAt(serveArchive(viewer, { archive: [archivedPrinter(), biscuit, pumpkin] }), '/archive');
    const list = await screen.findByRole('list', { name: 'Archived printers' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent('Mittens');
    expect(rows[0]).toHaveTextContent('Tabby 250');
    expect(rows[0]).toHaveTextContent('Oct 28, 2026');
    expect(rows[0]).toHaveTextContent('Was in left rack · B3, Warehouse');
    expect(rows[1]).toHaveTextContent('Was in table by the window · A1, Home');
    expect(rows[1]).toHaveTextContent('Biscuit');
    expect(rows[1]).toHaveTextContent('Calico Mini');
    expect(rows[1]).toHaveTextContent('Oct 14, 2026');
    expect(rows[2]).toHaveTextContent('Pumpkin');
    expect(rows[2]).toHaveTextContent('Had no place');
    expect(rows[2]).toHaveTextContent('Sep 2, 2026');
    expect(screen.getByText('3 printers off the farm. Their history is kept.')).toBeInTheDocument();
    expect(within(screen.getByRole('main')).getByRole('link', { name: 'Farm' })).toHaveAttribute(
      'href',
      '/',
    );
  });

  it('opens an archived printer from its row', async () => {
    const history = renderAt(serveArchive(viewer, { archive: [archivedPrinter()] }), '/archive');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('link', { name: /Mittens/ }));
    expect(history.location.pathname).toBe(`/archive/${MITTENS_ID}`);
  });

  it('says so when nothing is archived', async () => {
    renderAt(serveArchive(viewer, { archive: [] }), '/archive');
    expect(await screen.findByText('No printers are archived.')).toBeInTheDocument();
  });

  it('speaks Ukrainian', async () => {
    activateLocale('uk');
    renderAt(serveArchive(viewer, { archive: [archivedPrinter(), pumpkin] }), '/archive');
    expect(await screen.findByRole('heading', { level: 1, name: 'Архів' })).toBeInTheDocument();
    expect(await screen.findByText('Стояв: left rack · B3, Warehouse')).toBeInTheDocument();
    expect(screen.getByText(/Без місця/)).toBeInTheDocument();
    expect(screen.getByText(/2 принтери поза фермою/)).toBeInTheDocument();
  });

  it('marks a notification about an archived printer and links it to the archive', async () => {
    const fetch = serveArchive(viewer, {
      archive: [archivedPrinter()],
      notifications: [
        notification({
          id: '00000000-0000-4000-8000-0000000000b1',
          printerId: MITTENS_ID,
          printerName: 'Mittens',
          readAt: '2026-10-26T23:20:00.000Z',
        }),
        notification({
          id: '00000000-0000-4000-8000-0000000000b2',
          printerId: BISCUIT_ID,
          printerName: 'Biscuit',
          readAt: '2026-10-26T23:20:00.000Z',
        }),
      ],
    });
    renderAt(fetch, '/notifications');
    const mittens = await screen.findByRole('link', { name: /Mittens/ });
    await waitFor(() => expect(within(mittens).getByText('archived')).toBeInTheDocument());
    expect(mittens).toHaveAttribute('href', `/archive/${MITTENS_ID}`);
    const biscuitLine = screen.getByRole('link', { name: /Biscuit/ });
    expect(within(biscuitLine).queryByText('archived')).toBeNull();
    expect(biscuitLine).toHaveAttribute('href', `/printers/${BISCUIT_ID}`);
  });
});
