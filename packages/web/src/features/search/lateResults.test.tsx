import { DEFAULT_SETTINGS } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import { fakeFetch, me, PRODUCTION_VIEWS } from '../../test/fixtures.ts';

const code = vi.hoisted(() => Promise.withResolvers<void>());
vi.mock('./SearchResults.tsx', async (original) => {
  await code.promise;
  return original();
});

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

beforeEach(() => vi.stubGlobal('WebSocket', SilentSocket));
afterEach(() => vi.unstubAllGlobals());

it('keeps what was typed, the cursor and Enter while the results’ code is on its way', async () => {
  const settings = { ...DEFAULT_SETTINGS };
  const fetch = fakeFetch((_method, path) => {
    if (path === '/api/auth/me') {
      return { status: 200, body: me({ permissions: PRODUCTION_VIEWS }) };
    }
    if (path === '/api/settings') {
      return { status: 200, body: { farm: settings, mine: {}, effective: settings } };
    }
    if (path === '/api/search') return { status: 200, body: { query: 'queues', sections: [] } };
    return { status: 404, body: { error: 'Not here' } };
  });
  const history = createMemoryHistory({ initialEntries: ['/orders'] });
  render(<App fetch={fetch} history={history} />);
  await screen.findByRole('complementary', { name: 'Main menu' });
  fireEvent.keyDown(document.body, { key: 'k', code: 'KeyK', ctrlKey: true });
  const field = await screen.findByRole<HTMLInputElement>('combobox', { name: 'Search' });
  await userEvent.setup().type(field, 'queues{Enter}');
  expect(history.location.pathname).toBe('/orders');

  code.resolve();
  await screen.findByRole('option', { name: 'Queues' }).catch(() => null);
  expect(field.value).toBe('queues');
  await waitFor(() => expect(history.location.pathname).toBe('/queues'));
});
