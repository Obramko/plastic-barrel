import { FakeClock } from '@plastic-barrel/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { LocationView, PowerSourceView } from '../../app/locations.ts';
import { fakeFetch, me, place, printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import type { FarmDisplay } from '../farm/display.ts';
import { PlaceDialog } from '../farm/PlaceDialog.tsx';
import { Places } from '../farm/Places.tsx';
import { LocationsPanel } from './LocationsPanel.tsx';

const clock = new FakeClock(TEST_NOW);

const CAT_ROOM: LocationView = {
  id: '00000000-0000-4000-8000-0000000000a1',
  name: 'Cat room',
  timeZone: null,
  isDefault: true,
  sort: 0,
  lastVisitAt: '2026-10-26T07:40:00.000Z',
  powerSourceId: null,
};
const ATTIC: LocationView = {
  id: '00000000-0000-4000-8000-0000000000a2',
  name: 'Attic',
  timeZone: 'Europe/London',
  isDefault: false,
  sort: 1,
  lastVisitAt: null,
  powerSourceId: null,
};
const GENERATOR: PowerSourceView = {
  id: '00000000-0000-4000-8000-0000000000e1',
  locationId: CAT_ROOM.id,
  name: 'Building generator',
  capacity: 6,
  heating: 0,
  drawing: [],
  serves: { location: false, places: [], printers: [] },
};

function farmFetch(extra: (method: string, path: string, body: unknown) => unknown = () => null) {
  return fakeFetch((method, path, body) => {
    const answer = extra(method, path, body);
    if (answer !== null && answer !== undefined)
      return answer as { status: number; body?: unknown };
    if (path === '/api/auth/me') {
      return {
        status: 200,
        body: me({
          roles: ['admin'],
          permissions: ['locations.manage', 'printers.manage', 'printers.view', 'settings.manage'],
        }),
      };
    }
    if (path === '/api/locations') return { status: 200, body: [CAT_ROOM, ATTIC] };
    if (path === '/api/power-sources') return { status: 200, body: [GENERATOR] };
    if (path === '/api/places') return { status: 200, body: [place()] };
    if (path === '/api/printers') return { status: 200, body: [printer()] };
    if (path.endsWith('/hours')) {
      return {
        status: 200,
        body: {
          weekly: path.includes(CAT_ROOM.id)
            ? [1, 2, 3, 4, 5].map((day) => ({ day, from: '08:00', to: '18:00' }))
            : [],
          breaks: path.includes(CAT_ROOM.id)
            ? [{ days: [1, 2, 3, 4, 5], from: '12:40', to: '13:40' }]
            : [],
          assumedDays: [],
        },
      };
    }
    if (path === '/api/schedules/exceptions') return { status: 200, body: [] };
    return { status: 404 };
  });
}

describe('the locations tab', () => {
  it('shows the farm’s locations with their zones', async () => {
    renderInApp(<LocationsPanel farmZone="Europe/Paris" />, { clock, fetch: farmFetch() });
    const room = await screen.findByRole('region', { name: 'Cat room' });
    expect(within(room).getByText('Default')).toBeInTheDocument();
    expect(within(room).getByText('Follows the farm’s zone: Europe/Paris')).toBeInTheDocument();
    expect(
      await within(room).findByText('Mon–Fri 08:00–18:00 · break Mon–Fri 12:40–13:40'),
    ).toBeInTheDocument();
    expect(within(room).getByText('1 place, 1 printer')).toBeInTheDocument();
    const attic = screen.getByRole('region', { name: 'Attic' });
    expect(within(attic).getByText('Time zone Europe/London')).toBeInTheDocument();
    expect(
      await within(attic).findByText('Not set. This location has no visits.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a UTC farm zone shows the warning', async () => {
    renderInApp(<LocationsPanel farmZone="UTC" />, { clock, fetch: farmFetch() });
    expect(await screen.findByText(/still uses UTC/)).toBeInTheDocument();
  });

  it('saves a stretch past midnight in the working hours', async () => {
    const user = userEvent.setup();
    const fetch = farmFetch((method, path) =>
      method === 'PUT' && path.endsWith('/hours')
        ? { status: 200, body: { weekly: [], breaks: [] } }
        : null,
    );
    renderInApp(<LocationsPanel farmZone="Europe/Paris" />, { clock, fetch });
    const attic = await screen.findByRole('region', { name: 'Attic' });
    await user.click(within(attic).getByRole('button', { name: 'Working hours' }));
    const dialog = await screen.findByRole('dialog', { name: 'Working hours: Attic' });
    await user.click(within(dialog).getByRole('button', { name: 'Add hours on Friday' }));
    const from = within(dialog).getByLabelText('Friday, stretch 1, from');
    const to = within(dialog).getByLabelText('Friday, stretch 1, to');
    // A time field takes a whole value; typing it digit by digit is the browser's business.
    fireEvent.change(from, { target: { value: '22:00' } });
    fireEvent.change(to, { target: { value: '00:30' } });
    expect(within(dialog).getByText('until the next day')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: `/api/locations/${ATTIC.id}/hours`,
        body: { weekly: [{ day: 5, from: '22:00', to: '00:30' }], breaks: [], assumedDays: [] },
      }),
    );
  });

  it('saves a break with the working hours, on the days that have hours', async () => {
    const user = userEvent.setup();
    const fetch = farmFetch((method, path) =>
      method === 'PUT' && path.endsWith('/hours')
        ? { status: 200, body: { weekly: [], breaks: [] } }
        : null,
    );
    renderInApp(<LocationsPanel farmZone="Europe/Paris" />, { clock, fetch });
    const attic = await screen.findByRole('region', { name: 'Attic' });
    await user.click(within(attic).getByRole('button', { name: 'Working hours' }));
    const dialog = await screen.findByRole('dialog', { name: 'Working hours: Attic' });
    await user.click(within(dialog).getByRole('button', { name: 'Add hours on Saturday' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add a break' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: `/api/locations/${ATTIC.id}/hours`,
        body: {
          weekly: [{ day: 6, from: '09:00', to: '17:00' }],
          breaks: [{ days: [6], from: '12:00', to: '13:00' }],
          assumedDays: [],
        },
      }),
    );
  });

  it('saves the days where someone may be there (location hours mode spec 5.2)', async () => {
    const user = userEvent.setup();
    const fetch = farmFetch((method, path) =>
      method === 'PUT' && path.endsWith('/hours')
        ? { status: 200, body: { weekly: [], breaks: [], assumedDays: [] } }
        : null,
    );
    renderInApp(<LocationsPanel farmZone="Europe/Paris" />, { clock, fetch });
    const attic = await screen.findByRole('region', { name: 'Attic' });
    await user.click(within(attic).getByRole('button', { name: 'Working hours' }));
    const dialog = await screen.findByRole('dialog', { name: 'Working hours: Attic' });
    // A day without hours has no mode.
    expect(within(dialog).queryByRole('radiogroup', { name: 'Saturday: who is there' })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Add hours on Friday' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add hours on Saturday' }));
    const saturday = within(dialog).getByRole('radiogroup', { name: 'Saturday: who is there' });
    expect(within(saturday).getByRole('radio', { name: 'Someone is always there' })).toBeChecked();
    await user.click(within(saturday).getByRole('radio', { name: 'Someone may be there' }));
    const [explain] = within(dialog).getAllByRole('button', { name: 'What the modes mean' });
    if (explain === undefined) throw new Error('No button explains the modes');
    await user.click(explain);
    expect(await screen.findByText(/only theirs count, for the whole day/)).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: `/api/locations/${ATTIC.id}/hours`,
        body: {
          weekly: [
            { day: 5, from: '09:00', to: '17:00' },
            { day: 6, from: '09:00', to: '17:00' },
          ],
          breaks: [],
          assumedDays: [6],
        },
      }),
    );
  });

  it('sets a location’s power source among its own', async () => {
    const user = userEvent.setup();
    const fetch = farmFetch((method, path) =>
      method === 'PUT' && path === `/api/locations/${CAT_ROOM.id}`
        ? { status: 200, body: { ...CAT_ROOM, powerSourceId: GENERATOR.id } }
        : null,
    );
    renderInApp(<LocationsPanel farmZone="Europe/Paris" />, { clock, fetch });
    const room = await screen.findByRole('region', { name: 'Cat room' });
    await user.click(within(room).getByRole('button', { name: 'Edit Cat room' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit location' });
    await user.click(within(dialog).getByRole('button', { name: /Power source/ }));
    await user.click(await screen.findByRole('option', { name: 'Building generator' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: `/api/locations/${CAT_ROOM.id}`,
        body: { name: 'Cat room', timeZone: null, powerSourceId: GENERATOR.id },
      }),
    );
  });
});

describe('the camera access of a location', () => {
  it('follows the farm until the location sets its own, and saves only a change', async () => {
    const user = userEvent.setup();
    const url = `/api/settings/location/${CAT_ROOM.id}`;
    const fetch = farmFetch((method, path) => {
      if (method === 'PUT' && path === `/api/locations/${CAT_ROOM.id}`) {
        return { status: 200, body: CAT_ROOM };
      }
      if (path !== url) return null;
      const cameraAccess = {
        value: method === 'PUT' ? 'direct' : 'server',
        from: method === 'PUT' ? 'location' : 'farm',
        farm: 'server',
        location: method === 'PUT' ? 'direct' : null,
      };
      return { status: 200, body: { cameraAccess } };
    });
    renderInApp(<LocationsPanel farmZone="Europe/Paris" />, { clock, fetch });
    const room = await screen.findByRole('region', { name: 'Cat room' });
    await user.click(within(room).getByRole('button', { name: 'Edit Cat room' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit location' });
    expect(
      await within(dialog).findByText('Follows the farm: Through the server'),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole('radio', { name: 'Straight from the printer' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: url,
        body: { cameraAccess: 'direct' },
      }),
    );
  });
});

describe('how long a cleared printer of a location waits for its visit (rethink spec 7.3a)', () => {
  it('follows the farm while empty and saves the location’s own minutes', async () => {
    const user = userEvent.setup();
    const url = `/api/settings/location/${CAT_ROOM.id}`;
    const fetch = farmFetch((method, path) => {
      if (method === 'PUT' && path === `/api/locations/${CAT_ROOM.id}`) {
        return { status: 200, body: CAT_ROOM };
      }
      if (path !== url) return null;
      const saved = method === 'PUT';
      return {
        status: 200,
        body: {
          chooseTogetherMin: {
            value: saved ? 3 : 10,
            from: saved ? 'location' : 'farm',
            farm: 10,
            location: saved ? 3 : null,
          },
          cameraAccess: { value: 'server', from: 'farm', farm: 'server', location: null },
        },
      };
    });
    renderInApp(<LocationsPanel farmZone="Europe/Paris" />, { clock, fetch });
    const room = await screen.findByRole('region', { name: 'Cat room' });
    await user.click(within(room).getByRole('button', { name: 'Edit Cat room' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit location' });
    const field = await within(dialog).findByRole('textbox', {
      name: /Wait for the rest of the visit/,
    });
    expect(field).toHaveValue('');
    expect(field).toHaveAccessibleDescription(/Empty uses the farm value: 10 minutes\./);
    await user.type(field, '3');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: url,
        body: { chooseTogetherMin: 3 },
      }),
    );
  });
});

describe('what the queues of a location take from a group first (order dates spec)', () => {
  it('follows the farm until the location sets its own, and saves only a change', async () => {
    const user = userEvent.setup();
    const url = `/api/settings/location/${CAT_ROOM.id}`;
    const fetch = farmFetch((method, path) => {
      if (method === 'PUT' && path === `/api/locations/${CAT_ROOM.id}`) {
        return { status: 200, body: CAT_ROOM };
      }
      if (path !== url) return null;
      const groupPick = {
        value: 'missing_part',
        from: 'farm',
        farm: 'missing_part',
        location: null,
      };
      return { status: 200, body: { groupPick } };
    });
    renderInApp(<LocationsPanel farmZone="Europe/Paris" />, { clock, fetch });
    const room = await screen.findByRole('region', { name: 'Cat room' });
    await user.click(within(room).getByRole('button', { name: 'Edit Cat room' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit location' });
    const inherit = await within(dialog).findByRole('radio', { name: /^As on the farm/ });
    expect(inherit).toBeChecked();
    expect(inherit).toHaveAccessibleName(/There now: the missing part first\.$/);
    await user.click(within(dialog).getByRole('radio', { name: /Less idle time/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: url,
        body: { groupPick: 'least_idle' },
      }),
    );
  });
});

describe('how a location hears of a spool that will run out (spool runout warning design)', () => {
  it('follows the farm until it sets its own, and saves only a change', async () => {
    const user = userEvent.setup();
    const url = `/api/settings/location/${CAT_ROOM.id}`;
    const fetch = farmFetch((method, path) => {
      if (method === 'PUT' && path === `/api/locations/${CAT_ROOM.id}`) {
        return { status: 200, body: CAT_ROOM };
      }
      if (path !== url) return null;
      const level = (farm: string) => ({ value: farm, from: 'farm', farm, location: null });
      return {
        status: 200,
        body: { spoolRunoutNotice: level('visit'), spoolRunoutAway: level('at_once') },
      };
    });
    renderInApp(<LocationsPanel farmZone="Europe/Paris" />, { clock, fetch });
    const room = await screen.findByRole('region', { name: 'Cat room' });
    await user.click(within(room).getByRole('button', { name: 'Edit Cat room' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit location' });
    const away = await within(dialog).findByRole('radiogroup', {
      name: 'A spool that will run out when nobody is there',
    });
    const inherit = within(away).getByRole('radio', { name: /^As on the farm/ });
    expect(inherit).toBeChecked();
    expect(inherit).toHaveAccessibleName(/There now: at once, with a sound\.$/);
    await user.click(within(away).getByRole('radio', { name: /^Quietly, in the farewell/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: url,
        body: { spoolRunoutAway: 'farewell' },
      }),
    );
  });
});

describe('the place dialog', () => {
  it('offers every location and defaults to the default one', async () => {
    const user = userEvent.setup();
    const fetch = farmFetch((method, path) =>
      method === 'POST' && path === '/api/places' ? { status: 201, body: place() } : null,
    );
    renderInApp(<PlaceDialog target={{ kind: 'add' }} printers={[]} onClose={() => {}} />, {
      clock,
      fetch,
    });
    const dialog = await screen.findByRole('dialog', { name: 'Add place' });
    const location = await within(dialog).findByRole('button', { name: /Location/ });
    expect(location).toHaveTextContent('Cat room');
    await user.click(location);
    expect(screen.getByRole('option', { name: 'Attic' })).toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: 'Attic' }));
    await user.type(within(dialog).getByRole('textbox', { name: /Name/ }), 'Attic shelf');
    await user.click(within(dialog).getByRole('button', { name: 'Add place' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual(
        expect.objectContaining({
          method: 'POST',
          path: '/api/places',
          body: expect.objectContaining({ name: 'Attic shelf', locationId: ATTIC.id }),
        }),
      ),
    );
  });
});

describe('places on the farm page', () => {
  const display = {
    device: 'computer',
    style: 'cards',
    places: 'all',
    sort: { column: 'name', direction: 'ascending' },
  } as unknown as FarmDisplay;
  const rack = place({ locationId: CAT_ROOM.id });
  const atticShelf = place({
    id: '00000000-0000-4000-8000-0000000000c9',
    name: 'Attic shelf',
    locationId: ATTIC.id,
  });
  const luna = printer({ name: 'Luna' });
  const oreo = printer({
    id: '00000000-0000-4000-8000-000000000009',
    name: 'Oreo',
    location: { id: ATTIC.id, name: 'Attic' },
    place: { id: atticShelf.id, name: 'Attic shelf', row: 0, column: 0 },
  });

  it('fold under a location heading only with two or more locations', async () => {
    const render = (locations: LocationView[]) =>
      renderInApp(
        <Places
          printers={[luna, oreo]}
          places={[rack, atticShelf]}
          now={TEST_NOW}
          needsYou={new Set()}
          display={display}
          onStyleChange={() => {}}
          onSortChange={() => {}}
        />,
        {
          clock,
          fetch: fakeFetch((_method, path) =>
            path === '/api/locations' ? { status: 200, body: locations } : { status: 404 },
          ),
        },
      );
    const two = render([CAT_ROOM, ATTIC]);
    const attic = await screen.findByRole('region', { name: 'Attic' });
    expect(within(attic).getByRole('region', { name: 'Attic shelf' })).toBeInTheDocument();
    expect(within(attic).getByText('Europe/London')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Cat room' })).toBeInTheDocument();
    two.unmount();
    render([CAT_ROOM]);
    expect(await screen.findByRole('region', { name: 'Attic shelf' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Cat room' })).toBeNull();
  });
});
