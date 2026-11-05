import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { LocationView, PowerSourceView } from '../../app/locations.ts';
import { fakeFetch, me, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { PowerSourcesPanel } from './PowerSourcesPanel.tsx';

const clock = new FakeClock(TEST_NOW);

const CAT_ROOM: LocationView = {
  id: '00000000-0000-4000-8000-0000000000a1',
  name: 'Cat room',
  timeZone: null,
  isDefault: true,
  sort: 0,
  lastVisitAt: null,
  powerSourceId: null,
};
const ATTIC: LocationView = {
  ...CAT_ROOM,
  id: '00000000-0000-4000-8000-0000000000a2',
  name: 'Attic',
  isDefault: false,
};

const SHELF: PowerSourceView = {
  id: '00000000-0000-4000-8000-0000000000e1',
  locationId: CAT_ROOM.id,
  name: 'Shelf inverter',
  capacity: 4,
  heating: 3,
  drawing: ['Tiger', 'Luna', 'Socks', 'Mittens'].map((name, index) => ({
    id: `00000000-0000-4000-8000-00000000000${index + 1}`,
    name,
  })),
  serves: {
    location: false,
    places: [{ id: '00000000-0000-4000-8000-0000000000c1', name: 'Shelf' }],
    printers: [],
  },
};

function serve(extra: (method: string, path: string, body: unknown) => unknown = () => null) {
  return fakeFetch((method, path, body) => {
    const answer = extra(method, path, body);
    if (answer !== null && answer !== undefined)
      return answer as { status: number; body?: unknown };
    if (path === '/api/auth/me') {
      return {
        status: 200,
        body: me({ permissions: ['power.manage', 'printers.view', 'settings.manage'] }),
      };
    }
    if (path === '/api/locations') return { status: 200, body: [CAT_ROOM, ATTIC] };
    if (path === '/api/power-sources') return { status: 200, body: [SHELF] };
    return { status: 404 };
  });
}

describe('the power tab', () => {
  it('shows each source with what heats now and what it serves', async () => {
    renderInApp(<PowerSourcesPanel />, { clock, fetch: serve() });
    const card = await screen.findByRole('region', { name: 'Shelf inverter' });
    expect(within(card).getByText('Capacity: 4 start-cost units')).toBeInTheDocument();
    expect(within(card).getByText('3 of 4')).toBeInTheDocument();
    expect(within(card).getByText('Shelf')).toBeInTheDocument();
    expect(within(card).getByText('4 printers: Tiger, Luna, Socks, Mittens')).toBeInTheDocument();
    expect(
      screen.getByText('No power sources here: the printers have no limit.'),
    ).toBeInTheDocument();
  });

  it('refuses to delete a source in use and says what to do', async () => {
    const user = userEvent.setup();
    const fetch = serve((method) =>
      method === 'DELETE'
        ? { status: 409, body: { code: 'power_source_in_use', error: 'in use' } }
        : null,
    );
    renderInApp(<PowerSourcesPanel />, { clock, fetch });
    const card = await screen.findByRole('region', { name: 'Shelf inverter' });
    await user.click(within(card).getByRole('button', { name: 'Delete Shelf inverter' }));
    expect(
      await within(card).findByText(
        'Not deleted: 4 printers use this source. Give them another source first, on their place or on the printers.',
      ),
    ).toBeInTheDocument();
  });

  it('adds a source with a name, a location and a capacity', async () => {
    const user = userEvent.setup();
    const fetch = serve((method, path) =>
      method === 'POST' && path === '/api/power-sources' ? { status: 201, body: SHELF } : null,
    );
    renderInApp(<PowerSourcesPanel />, { clock, fetch });
    await user.click(await screen.findByRole('button', { name: 'Add power source' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add power source' });
    await user.type(within(dialog).getByRole('textbox', { name: /Name/ }), 'Attic fuse');
    await user.click(within(dialog).getByRole('button', { name: /Location/ }));
    await user.click(await screen.findByRole('option', { name: 'Attic' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add power source' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: '/api/power-sources',
        body: { name: 'Attic fuse', locationId: ATTIC.id, capacity: 1 },
      }),
    );
  });
});
