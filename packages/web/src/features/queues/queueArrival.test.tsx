import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import { FARM_LOCATION, fakeFetch, me, PRODUCTION_VIEWS } from '../../test/fixtures.ts';
import type { Queue } from './queries.ts';

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const ATTIC = { ...FARM_LOCATION, id: '00000000-0000-4000-8000-0000000000a9', name: 'Attic' };

const queue = (id: string, locationId: string, name: string): Queue => ({
  id,
  owner: { kind: 'location', id: locationId },
  preset: null,
  name,
  position: 0,
  conditions: { type: 'group', op: 'and', not: false, children: [] },
  teams: [],
  colour: 'series-2',
  schedulerId: 'player',
  rows: [],
  end: null,
});

beforeEach(() => vi.stubGlobal('WebSocket', SilentSocket));
afterEach(() => vi.unstubAllGlobals());

it('goes to the queue a link names, and leaves the tabs alone from then on', async () => {
  const fetch = fakeFetch((_method, path) => {
    if (path === '/api/auth/me') {
      return { status: 200, body: me({ permissions: ['printers.view', ...PRODUCTION_VIEWS] }) };
    }
    if (path === '/api/locations') return { status: 200, body: [FARM_LOCATION, ATTIC] };
    if (path === `/api/locations/${ATTIC.id}/queues`) {
      return {
        status: 200,
        body: [queue('naps', ATTIC.id, 'After naps'), queue('mice', ATTIC.id, 'Mice first')],
      };
    }
    if (path.endsWith('/queues')) {
      return { status: 200, body: [queue('purr', FARM_LOCATION.id, 'Purr')] };
    }
    if (path === '/api/printers' || path === '/api/plates' || path === '/api/parts') {
      return { status: 200, body: [] };
    }
    return { status: 404, body: { error: 'Not here' } };
  });
  const history = createMemoryHistory({
    initialEntries: [`/queues?location=${ATTIC.id}&queue=mice`],
  });
  render(<App fetch={fetch} history={history} />);

  const section = await screen.findByRole('region', { name: 'Mice first' });
  await waitFor(() => expect(section).toHaveFocus());
  const attic = screen.getByRole('tab', { name: 'Attic' });
  expect(attic).toHaveAttribute('aria-selected', 'true');

  const user = userEvent.setup();
  await user.click(screen.getByRole('tab', { name: FARM_LOCATION.name }));
  await screen.findByRole('region', { name: 'Purr' });
  await user.keyboard('{ArrowRight}');
  await screen.findByRole('region', { name: 'Mice first' });
  expect(attic).toHaveFocus();
});
