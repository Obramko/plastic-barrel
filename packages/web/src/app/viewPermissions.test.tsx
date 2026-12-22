import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeFetch, me } from '../test/fixtures.ts';
import { App } from './App.tsx';

// Seeing production needs a permission of its own (spec 6.2c): without it the menu has no link to
// the page, and the page's address says which permission it needs.

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

function serve(permissions: string[]) {
  return fakeFetch((_method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: me({ permissions }) };
    if (path === '/api/printers' || path === '/api/places') return { status: 200, body: [] };
    if (path === '/api/print-runs/details-count') return { status: 200, body: { count: 2 } };
    return { status: 404, body: { error: 'Not here' } };
  });
}

function renderAt(path: string, permissions: string[]) {
  const fetch = serve(permissions);
  render(<App fetch={fetch} history={createMemoryHistory({ initialEntries: [path] })} />);
  return fetch;
}

const menu = () => screen.getByRole('complementary', { name: 'Main menu' });

describe('production view permissions in the app', () => {
  beforeEach(() => vi.stubGlobal('WebSocket', SilentSocket));
  afterEach(() => vi.unstubAllGlobals());

  it('hides production from the menu without its views, and asks for no count', async () => {
    const fetch = renderAt('/', ['printers.view']);
    await screen.findByRole('heading', { name: 'Farm' });
    const links = within(menu())
      .queryAllByRole('link')
      .map((link) => link.textContent);
    for (const page of ['Orders', 'Queues', 'Needs details', 'Parts', 'Schedules']) {
      expect(links.some((text) => text?.startsWith(page))).toBe(false);
    }
    expect(within(menu()).queryByRole('heading', { name: 'Production' })).toBeNull();
    expect(within(menu()).queryByRole('button', { name: 'Catalog' })).toBeNull();
    expect(fetch.calls.some((call) => call.path === '/api/print-runs/details-count')).toBe(false);
  });

  it('shows the pages whose views are held', async () => {
    renderAt('/', ['printers.view', 'orders.view', 'catalog.view', 'presence.view']);
    await screen.findByRole('heading', { name: 'Farm' });
    expect(within(menu()).getByRole('heading', { name: 'Production' })).toBeVisible();
    expect(within(menu()).getByRole('link', { name: 'Orders' })).toBeVisible();
    expect(within(menu()).queryByRole('link', { name: /^Queues/ })).toBeNull();
    expect(within(menu()).queryByRole('link', { name: /^Needs details/ })).toBeNull();
    expect(within(menu()).getByRole('button', { name: 'Catalog' })).toBeVisible();
    // Everyone's weeks moved from the scheduler's fold to the calendar in the top group.
    expect(within(menu()).getByRole('link', { name: 'Calendar' })).toBeVisible();
    expect(within(menu()).queryByRole('button', { name: 'Scheduler' })).toBeNull();
  });

  it('a permission that changes a page shows its link too', async () => {
    renderAt('/', ['printers.view', 'prints.reject']);
    await screen.findByRole('heading', { name: 'Farm' });
    expect(await within(menu()).findByRole('link', { name: /^Needs details/ })).toBeVisible();
  });

  it.each([
    ['/orders', 'Orders', 'View orders'],
    ['/queues', 'Queues', 'View queues'],
    ['/print-schedule', 'Print schedule', 'View queues'],
    ['/parts', 'Parts', 'View the catalog'],
    ['/needs-details', 'Needs details', 'View rejects and prints that need details'],
    ['/rejects', 'Rejects', 'View rejects and prints that need details'],
    ['/calendar', 'Calendar', 'View everyone’s schedules'],
  ])('%s says which permission it needs', async (path, title, permission) => {
    const fetch = renderAt(path, ['printers.view']);
    expect(await screen.findByRole('heading', { name: title, level: 1 })).toBeVisible();
    expect(screen.getByText(`This page needs the “${permission}” permission.`)).toBeVisible();
    expect(fetch.calls.some((call) => call.path.startsWith(`/api${path}`))).toBe(false);
  });
});
