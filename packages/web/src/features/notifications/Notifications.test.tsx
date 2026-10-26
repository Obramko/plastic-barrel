import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import type { Notification } from '../../app/api.ts';
import { activateLocale } from '../../i18n/i18n.ts';
import { fakeFetch, me, notification } from '../../test/fixtures.ts';

const clock = new FakeClock(new Date('2026-10-26T23:43:00Z'));

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const oreo = notification({
  id: '00000000-0000-4000-8000-0000000000c1',
  kind: 'needs_check',
  printerName: 'Oreo',
  createdAt: '2026-10-26T23:41:00.000Z',
});
const luna = notification({
  id: '00000000-0000-4000-8000-0000000000c2',
  kind: 'print_cancelled',
  printerName: 'Luna',
  createdAt: '2026-10-26T23:38:00.000Z',
});
const ginger = notification({
  id: '00000000-0000-4000-8000-0000000000c3',
  kind: 'print_finished',
  printerName: 'Ginger',
  createdAt: '2026-10-26T23:10:00.000Z',
});
const tiger = notification({
  id: '00000000-0000-4000-8000-0000000000c4',
  kind: 'printer_offline',
  printerName: 'Tiger',
  printerId: null,
  createdAt: '2026-10-25T20:16:00.000Z',
  readAt: '2026-10-25T21:00:00.000Z',
});

/** The navigation links to the notifications, in the sidebar and in the bottom bar. */
function notificationLinks(name: string | RegExp) {
  return screen.queryAllByRole('link', { name });
}

/** A fake server whose notifications become read as the requests say. */
function serve(start: Notification[]) {
  let list = start;
  return fakeFetch((method, path, body, query) => {
    if (path === '/api/auth/me') return { status: 200, body: me() };
    if (path === '/api/printers') return { status: 200, body: [] };
    if (path === '/api/notifications' && method === 'GET') {
      const unread = query.get('unread') === 'true';
      return { status: 200, body: list.filter((n) => !unread || n.readAt === null) };
    }
    if (path === '/api/notifications/read') {
      const ids = (body as { ids: string[] }).ids;
      list = list.map((n) =>
        ids.includes(n.id) ? { ...n, readAt: clock.now().toISOString() } : n,
      );
      return { status: 204 };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

function renderNotifications(fetch: typeof globalThis.fetch) {
  render(
    <App
      fetch={fetch}
      clock={clock}
      history={createMemoryHistory({ initialEntries: ['/notifications'] })}
    />,
  );
}

describe('notifications', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('lists notifications by day with what happened', async () => {
    renderNotifications(serve([oreo, luna, ginger, tiger]));

    const list = await screen.findByRole('region', { name: 'Notification list' });
    await waitFor(() => expect(list).toHaveTextContent('Oreo'));
    expect(list).toHaveTextContent('Today');
    expect(list).toHaveTextContent('Needs a check');
    expect(list).toHaveTextContent('Print cancelled');
    expect(list).toHaveTextContent('Print finished, clear the plate');
    expect(list).toHaveTextContent('Yesterday');
    expect(list).toHaveTextContent('Went offline');
    expect(within(list).getByRole('link', { name: 'Oreo' })).toHaveAttribute(
      'href',
      `/printers/${oreo.printerId}`,
    );
    expect(within(list).queryByRole('link', { name: 'Tiger' })).toBeNull();
  });

  it('marks one as read and the badge counts down', async () => {
    const fetch = serve([oreo, luna, ginger, tiger]);
    renderNotifications(fetch);
    const user = userEvent.setup();

    await waitFor(() => expect(notificationLinks(/^Notifications\W+3 unread$/)).toHaveLength(2));
    await user.click(await screen.findByRole('button', { name: 'Mark Luna as read' }));

    expect(fetch.calls).toContainEqual({
      method: 'POST',
      path: '/api/notifications/read',
      body: { ids: [luna.id] },
    });
    await waitFor(() => expect(notificationLinks(/^Notifications\W+2 unread$/)).toHaveLength(2));
    expect(screen.queryByRole('button', { name: 'Mark Luna as read' })).toBeNull();
  });

  it('marks all as read and the badge goes away', async () => {
    const fetch = serve([oreo, luna, ginger, tiger]);
    renderNotifications(fetch);
    const user = userEvent.setup();

    await waitFor(() => expect(notificationLinks(/^Notifications\W+3 unread$/)).toHaveLength(2));
    await user.click(screen.getByRole('button', { name: 'Mark all as read' }));

    expect(fetch.calls).toContainEqual({
      method: 'POST',
      path: '/api/notifications/read',
      body: { ids: [oreo.id, luna.id, ginger.id] },
    });
    await waitFor(() => expect(notificationLinks('Notifications')).toHaveLength(2));
    expect(screen.getByRole('button', { name: 'Mark all as read' })).toBeDisabled();
  });

  it('shows only unread notifications when asked', async () => {
    renderNotifications(serve([oreo, tiger]));
    const user = userEvent.setup();

    const list = await screen.findByRole('region', { name: 'Notification list' });
    await waitFor(() => expect(list).toHaveTextContent('Tiger'));
    await user.click(screen.getByRole('checkbox', { name: 'Unread only' }));
    await waitFor(() => expect(list).not.toHaveTextContent('Tiger'));
    expect(list).toHaveTextContent('Oreo');
  });

  it('counts unread notifications with the Ukrainian plural', async () => {
    activateLocale('uk');
    renderNotifications(serve([oreo, luna, ginger, tiger]));
    // The page summary and the two navigation badges.
    expect(await screen.findAllByText('3 непрочитані', { exact: false })).toHaveLength(3);
  });
});
