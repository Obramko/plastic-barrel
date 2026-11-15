import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import { ATTIC, calendarAnswer, TOWER } from '../../test/calendar.ts';
import { fakeFetch, me, TEST_NOW } from '../../test/fixtures.ts';

// The clock of the tests stands at Monday 26 October 2026, 23:43 UTC.

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const VIEWER = me({ permissions: ['printers.view', 'printers.operate', 'presence.view'] });

function serve(who = VIEWER, locations = [TOWER, ATTIC]) {
  const reads: string[] = [];
  const fetch = fakeFetch((_method, path, _body, query) => {
    if (path === '/api/auth/me') return { status: 200, body: who };
    if (path === '/api/locations') return { status: 200, body: locations };
    if (path === '/api/presence/calendar') {
      reads.push(query.toString());
      return calendarAnswer(query);
    }
    if (path === '/api/printers' || path === '/api/places') return { status: 200, body: [] };
    return { status: 404, body: { error: 'Not here' } };
  });
  return Object.assign(fetch, { reads });
}

function renderAt(path: string, fetch = serve()) {
  const history = createMemoryHistory({ initialEntries: [path] });
  render(<App fetch={fetch} history={history} clock={new FakeClock(TEST_NOW)} />);
  return { fetch, history };
}

describe('the calendar page', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
    localStorage.clear();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('opens on the month, with every location, and reads the whole grid at once', async () => {
    const { fetch } = renderAt('/calendar');
    expect(await screen.findByRole('heading', { name: 'Calendar', level: 1 })).toBeVisible();
    const view = screen.getByRole('radiogroup', { name: 'View' });
    expect(within(view).getByRole('radio', { name: 'Month' })).toBeChecked();
    const location = await screen.findByRole('radiogroup', { name: 'Location' });
    const options = within(location).getAllByRole('radio');
    expect(options).toEqual(
      ['All', 'Cat tower', 'Attic'].map((name) => within(location).getByRole('radio', { name })),
    );
    expect(within(location).getByRole('radio', { name: 'All' })).toBeChecked();
    expect(await screen.findByText('October 2026')).toBeVisible();
    await waitFor(() => expect(fetch.reads.at(-1)).toBe('from=2026-09-28&to=2026-11-01'));
  });

  it('takes the view, the location and the period from the address', async () => {
    const { fetch } = renderAt(`/calendar?view=week&location=${ATTIC.id}&from=2026-11-18`);
    const view = await screen.findByRole('radiogroup', { name: 'View' });
    expect(within(view).getByRole('radio', { name: 'Week' })).toBeChecked();
    expect(
      within(await screen.findByRole('radiogroup', { name: 'Location' })).getByRole('radio', {
        name: 'Attic',
      }),
    ).toBeChecked();
    await waitFor(() => expect(fetch.reads.at(-1)).toBe('from=2026-11-16&to=2026-11-22'));
  });

  it('puts the choices into the address and moves by month', async () => {
    const user = userEvent.setup();
    const { history } = renderAt('/calendar');
    await user.click(await screen.findByRole('radio', { name: 'Cat tower' }));
    await waitFor(() => expect(history.location.search).toContain(`location=${TOWER.id}`));
    await user.click(screen.getByRole('button', { name: 'The month after' }));
    await waitFor(() => expect(history.location.search).toContain('from=2026-11-01'));
    expect(await screen.findByText('November 2026')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Today' }));
    await waitFor(() => expect(history.location.search).not.toContain('from='));
  });

  it('remembers the last view on this device', async () => {
    const user = userEvent.setup();
    const first = renderAt('/calendar');
    await user.click(await screen.findByRole('radio', { name: 'Week' }));
    await waitFor(() => expect(first.history.location.search).toContain('view=week'));
    document.body.innerHTML = '';
    renderAt('/calendar');
    const view = await screen.findByRole('radiogroup', { name: 'View' });
    expect(within(view).getByRole('radio', { name: 'Week' })).toBeChecked();
  });

  it('has no location control with one location', async () => {
    renderAt('/calendar', serve(VIEWER, [TOWER]));
    await screen.findByRole('radiogroup', { name: 'View' });
    expect(screen.queryByRole('radiogroup', { name: 'Location' })).toBeNull();
  });

  it('needs presence.view, and asks for nothing without it', async () => {
    const fetch = serve(me({ permissions: ['printers.view', 'printers.operate'] }));
    renderAt('/calendar', fetch);
    expect(
      await screen.findByText('This page needs the “View everyone’s schedules” permission.'),
    ).toBeVisible();
    expect(fetch.reads).toHaveLength(0);
  });

  it('takes the place of the schedules page', async () => {
    const { history } = renderAt('/schedules');
    await waitFor(() => expect(history.location.pathname).toBe('/calendar'));
    expect(history.location.search).toContain('view=people');
  });

  it('is linked in the menu under Notifications', async () => {
    renderAt('/calendar');
    const menu = await screen.findByRole('complementary', { name: 'Main menu' });
    expect(await within(menu).findByRole('link', { name: 'Calendar' })).toBeVisible();
    expect(within(menu).queryByRole('link', { name: 'Schedules' })).toBeNull();
  });
});
