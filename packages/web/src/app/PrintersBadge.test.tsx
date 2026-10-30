import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { activateLocale } from '../i18n/i18n.ts';
import { fakeFetch, me, printer, TEST_NOW } from '../test/fixtures.ts';
import { renderInApp } from '../test/render.tsx';
import { App } from './App.tsx';
import type { PrinterView } from './api.ts';
import { PrintersBadge } from './PrintersBadge.tsx';

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const broken = (n: number, name = `Cat ${n}`) => printer({ id: ID(n), name, state: 'error' });
const fine = (n: number, name = `Cat ${n}`) => printer({ id: ID(n), name });

function serve(printers: PrinterView[], permissions = ['printers.view', 'notifications.view']) {
  return fakeFetch((_method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: me({ permissions }) };
    if (path === '/api/printers') return { status: 200, body: printers };
    if (path === '/api/places') return { status: 200, body: [] };
    if (path === '/api/notifications/unread-count') return { status: 200, body: { count: 0 } };
    return { status: 404, body: { error: 'Not found' } };
  });
}

describe('PrintersBadge', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    activateLocale('en');
  });

  const show = (printers: PrinterView[]) =>
    renderInApp(<PrintersBadge placement="side" />, {
      clock: new FakeClock(TEST_NOW),
      fetch: serve(printers),
    });

  it('counts the printers with a problem and reads the count out in full', async () => {
    show([broken(1, 'Mittens'), broken(2, 'Luna'), fine(3, 'Socks')]);
    expect(await screen.findByText('2')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByText(', 2 printers need attention')).toHaveClass('sr-only');
  });

  it('uses the singular for one printer', async () => {
    show([broken(1, 'Mittens'), fine(2, 'Luna')]);
    expect(await screen.findByText(', 1 printer needs attention')).toBeInTheDocument();
  });

  it('shows 99+ from a hundred printers on, and still reads the whole count', async () => {
    show(Array.from({ length: 100 }, (_, index) => broken(index + 1)));
    expect(await screen.findByText('99+')).toBeInTheDocument();
    expect(screen.getByText(', 100 printers need attention')).toBeInTheDocument();
  });

  it('shows no badge when all printers are fine', async () => {
    const fetch = serve([fine(1, 'Mittens'), fine(2, 'Luna')]);
    renderInApp(<PrintersBadge placement="side" />, { clock: new FakeClock(TEST_NOW), fetch });
    await waitFor(() => expect(fetch.calls.some((c) => c.path === '/api/printers')).toBe(true));
    expect(screen.queryByText(/need/)).not.toBeInTheDocument();
    expect(screen.queryByText('0')).not.toBeInTheDocument();
  });

  it('reads Ukrainian plural forms for 1, 2 and 5', async () => {
    activateLocale('uk');
    const { unmount } = show([broken(1)]);
    expect(await screen.findByText(', 1 принтер потребує уваги')).toBeInTheDocument();
    unmount();
    const two = show([broken(1), broken(2)]);
    expect(await screen.findByText(', 2 принтери потребують уваги')).toBeInTheDocument();
    two.unmount();
    show(Array.from({ length: 5 }, (_, index) => broken(index + 1)));
    expect(await screen.findByText(', 5 принтерів потребують уваги')).toBeInTheDocument();
  });
});

describe('the Farm link in the main menu', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    activateLocale('en');
  });

  it('carries the count in its name, in the sidebar and in the bottom bar', async () => {
    const fetch = serve([broken(1, 'Mittens'), broken(2, 'Luna'), fine(3, 'Socks')]);
    render(<App fetch={fetch} history={createMemoryHistory({ initialEntries: ['/'] })} />);
    const links = await screen.findAllByRole('link', { name: 'Farm, 2 printers need attention' });
    expect(links).toHaveLength(2);
  });

  it('has no count for someone who may not see printers', async () => {
    const fetch = serve([broken(1)], ['notifications.view']);
    render(
      <App fetch={fetch} history={createMemoryHistory({ initialEntries: ['/notifications'] })} />,
    );
    await screen.findAllByRole('link', { name: 'Notifications' });
    expect(screen.queryByText(/need attention/)).not.toBeInTheDocument();
    expect(fetch.calls.some((call) => call.path === '/api/printers')).toBe(false);
  });
});
