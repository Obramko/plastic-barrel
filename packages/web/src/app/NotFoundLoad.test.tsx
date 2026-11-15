import { DEFAULT_SETTINGS } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fakeFetch, me } from '../test/fixtures.ts';
import { App } from './App.tsx';

// The not-found page arrives only when the test lets it: a slow connection, held still.
const connection = vi.hoisted(() => {
  let arrive = () => {};
  const arrived = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  return { arrived, arrive: () => arrive() };
});
vi.mock('../pages/NotFoundPage.tsx', async (original) => {
  await connection.arrived;
  return original();
});

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

beforeEach(() => {
  vi.stubGlobal('WebSocket', SilentSocket);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it('shows the page loading at an unknown address, then that nothing is there', async () => {
  const fetch = fakeFetch((_method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: me() };
    if (path === '/api/settings') {
      return {
        status: 200,
        body: { farm: DEFAULT_SETTINGS, mine: {}, effective: DEFAULT_SETTINGS },
      };
    }
    if (path === '/api/printers' || path === '/api/places' || path === '/api/notifications') {
      return { status: 200, body: [] };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
  render(<App fetch={fetch} history={createMemoryHistory({ initialEntries: ['/catnip'] })} />);

  expect(await screen.findByText('Loading…')).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Page not found' })).toBeNull();

  connection.arrive();
  expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeVisible();
});
