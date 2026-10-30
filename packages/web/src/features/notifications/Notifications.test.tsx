import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { act, render, screen, waitFor, within } from '@testing-library/react';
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

/** A stream that never gets through: every attempt closes at once. */
class RefusedSocket {
  onopen = null;
  onmessage = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  constructor() {
    setTimeout(() => this.onclose?.(new CloseEvent('close', { code: 1006 })), 0);
  }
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
/** Ginger's print, already read. */
const gingerRead = { ...ginger, readAt: '2026-10-26T23:15:00.000Z' };
const tiger = notification({
  id: '00000000-0000-4000-8000-0000000000c4',
  kind: 'printer_offline',
  printerName: 'Tiger',
  printerId: null,
  createdAt: '2026-10-25T20:16:00.000Z',
  readAt: '2026-10-25T21:00:00.000Z',
});

const MITTENS = '00000000-0000-4000-8000-000000000031';

/** Mittens failed three prints today: one row, not three. */
const mittensFailed = ['23:30', '23:20', '23:05'].map((time, index) =>
  notification({
    id: `00000000-0000-4000-8000-0000000000d${index}`,
    kind: 'print_failed',
    printerId: MITTENS,
    printerName: 'Mittens',
    createdAt: `2026-10-26T${time}:00.000Z`,
  }),
);

/** The navigation links to the notifications, in the sidebar and in the bottom bar. */
function notificationLinks(name: string | RegExp) {
  return screen.queryAllByRole('link', { name });
}

interface ServeOptions {
  timeZone?: string;
  language?: 'en' | 'uk';
  /** Answer marking as read with this status. */
  readStatus?: number;
  /** Who is signed in. */
  user?: ReturnType<typeof me>;
}

/** Newest first, ties by id, as the server sorts them. */
function newestFirst(a: Notification, b: Notification): number {
  return b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id);
}

/**
 * A fake server for one person: it pages like the real one (`limit`, `before`), counts their unread
 * ones and marks them read as the requests say.
 */
function serve(
  start: Notification[],
  { timeZone = 'UTC', language = 'en', readStatus = 204, user = me() }: ServeOptions = {},
) {
  let list = [...start].sort(newestFirst);
  const settings = {
    language,
    timeZone,
    visitToleranceMin: 20,
    visitIntervalMin: 0,
  };
  return fakeFetch((method, path, body, query) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/settings') {
      return {
        status: 200,
        body: { farm: { ...settings, telegramGroupS: 30 }, mine: {}, effective: settings },
      };
    }
    if (path === '/api/printers') return { status: 200, body: [] };
    if (path === '/api/notifications/unread-count') {
      return { status: 200, body: { count: list.filter((n) => n.readAt === null).length } };
    }
    if (path === '/api/notifications' && method === 'GET') {
      const unread = query.get('unread') === 'true';
      const limit = Number(query.get('limit') ?? 50);
      const before = query.get('before');
      const cursor = before === null ? -1 : list.findIndex((n) => n.id === before);
      if (before !== null && cursor === -1) return { status: 200, body: [] };
      const page = list
        .slice(cursor + 1)
        .filter((n) => !unread || n.readAt === null)
        .slice(0, limit);
      return { status: 200, body: page };
    }
    if (path === '/api/notifications' && method === 'DELETE') {
      list = [];
      return { status: 204 };
    }
    if (path === '/api/notifications/read') {
      if (readStatus !== 204) return { status: readStatus, body: { error: 'Database is down' } };
      const ids = (body as { ids: string[] }).ids;
      list = list.map((n) =>
        ids.includes(n.id) ? { ...n, readAt: clock.now().toISOString() } : n,
      );
      return { status: 204 };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

/** Distinct ids for generated notifications. */
const idFor = (prefix: number, index: number) =>
  `00000000-0000-4000-8${prefix}00-${index.toString(16).padStart(12, '0')}`;

function renderNotifications(fetch: typeof globalThis.fetch) {
  render(
    <App
      fetch={fetch}
      clock={clock}
      history={createMemoryHistory({ initialEntries: ['/notifications'] })}
    />,
  );
}

function readCalls(fetch: ReturnType<typeof serve>) {
  return fetch.calls.filter((call) => call.path === '/api/notifications/read');
}

let visibility: DocumentVisibilityState = 'visible';

describe('notifications', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
    visibility = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    activateLocale('en');
  });

  it('says above the page when the connection to the farm stays lost', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.stubGlobal('WebSocket', RefusedSocket);
    try {
      renderNotifications(serve([oreo]));
      const heading = await screen.findByRole('heading', { level: 1, name: 'Notifications' });
      expect(screen.queryByText(/No connection to the farm/)).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6000);
      });
      const banner = await screen.findByText(/No connection to the farm/);
      expect(
        banner.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('puts new notifications first, then earlier ones by day, and links rows to printers', async () => {
    renderNotifications(serve([{ ...oreo, reason: 'first_connection' }, luna, gingerRead, tiger]));

    const list = await screen.findByRole('region', { name: 'Notification list' });
    const fresh = await within(list).findByRole('region', { name: 'New' });
    expect(fresh).toHaveTextContent('Needs a check: connected for the first time');
    expect(fresh).toHaveTextContent('Print cancelled');
    expect(fresh).not.toHaveTextContent('Ginger');
    const earlier = within(list).getByRole('region', { name: 'Earlier' });
    expect(earlier.textContent).toMatch(
      /Today.*Ginger.*Print finished, clear the plate.*Yesterday.*Tiger.*Went offline/,
    );
    expect(earlier).not.toHaveTextContent('Oreo');
    expect(within(list).getByRole('link', { name: /^Oreo/ })).toHaveAttribute(
      'href',
      `/printers/${oreo.printerId}`,
    );
    expect(within(list).queryByRole('link', { name: /^Tiger/ })).toBeNull();
  });

  it('shows an unread notification older than 200 others as new, marks it read and clears the badge', async () => {
    const pumpkin = notification({
      id: '00000000-0000-4000-8000-0000000000e1',
      kind: 'print_failed',
      printerName: 'Pumpkin',
      createdAt: '2026-10-19T08:00:00.000Z',
    });
    const busyDay = Array.from({ length: 250 }, (_, index) =>
      notification({
        id: idFor(1, index),
        printerName: 'Socks',
        createdAt: new Date(clock.now().getTime() - (index + 1) * 60_000).toISOString(),
        readAt: clock.now().toISOString(),
      }),
    );
    const fetch = serve([...busyDay, pumpkin]);
    renderNotifications(fetch);

    const fresh = await screen.findByRole('region', { name: 'New' });
    await waitFor(() => expect(fresh).toHaveTextContent('Pumpkin'));
    expect(fresh).toHaveTextContent('October 19, 08:00');
    await waitFor(() =>
      expect(readCalls(fetch).map((call) => call.body)).toEqual([{ ids: [pumpkin.id] }]),
    );
    await waitFor(() => expect(notificationLinks('Notifications')).toHaveLength(2));
    expect(notificationLinks(/unread/)).toEqual([]);
  });

  it('fetches every unread notification, beyond one page', async () => {
    const many = Array.from({ length: 520 }, (_, index) =>
      notification({
        id: idFor(2, index),
        printerName: 'Mittens',
        createdAt: new Date(clock.now().getTime() - (index + 1) * 1000).toISOString(),
      }),
    );
    const fetch = serve(many);
    renderNotifications(fetch);

    expect(await screen.findByText('520 new')).toBeInTheDocument();
    await waitFor(() =>
      expect(
        readCalls(fetch)
          .flatMap((call) => (call.body as { ids: string[] }).ids)
          .sort(),
      ).toEqual(many.map((n) => n.id).sort()),
    );
  });

  it('deletes every notification after asking', async () => {
    const fetch = serve([oreo, tiger], {
      user: me({ permissions: ['notifications.manage', 'notifications.view', 'printers.view'] }),
    });
    renderNotifications(fetch);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Delete all' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete all notifications?' });
    expect(dialog).toHaveTextContent('This deletes every notification for everyone.');
    await user.click(within(dialog).getByRole('button', { name: 'Delete all' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'DELETE',
        path: '/api/notifications',
        body: undefined,
      }),
    );
    expect(await screen.findByText('No notifications yet.')).toBeInTheDocument();
    expect(screen.queryByText(/new$/)).toBeNull();
  });

  it('offers no delete without notifications.manage', async () => {
    renderNotifications(serve([oreo]));
    await screen.findByRole('region', { name: 'New' });
    expect(screen.queryByRole('button', { name: 'Delete all' })).toBeNull();
  });

  it('names the farm, who and why for a clearing hold, and keeps each hold on its own line', async () => {
    const hold = (index: number, kind: string, by: string | null, endsAt: string | null) =>
      notification({
        id: idFor(7, index),
        kind,
        printerId: null,
        printerName: '',
        hold: { by, note: 'visitors on site', endsAt },
        createdAt: `2026-10-26T23:0${index}:00.000Z`,
      });
    renderNotifications(
      serve([
        hold(1, 'clearing_hold_set', 'whiskers', '2026-10-26T23:55:00.000Z'),
        hold(2, 'clearing_hold_changed', 'mittens', null),
        hold(3, 'clearing_hold_set', 'whiskers', null),
        hold(4, 'clearing_hold_ended', null, '2026-10-26T23:55:00.000Z'),
      ]),
    );
    const list = await screen.findByRole('region', { name: 'Notification list' });
    await within(list).findByText(
      'Clearing on hold until 23:55, set by whiskers: visitors on site',
    );
    expect(within(list).getAllByText('Farm')).toHaveLength(4);
    expect(
      within(list).getByText(
        'Clearing hold changed by mittens: visitors on site, until someone ends it',
      ),
    ).toBeInTheDocument();
    expect(
      within(list).getByText('Clearing on hold, set by whiskers: visitors on site'),
    ).toBeVisible();
    expect(within(list).getByText('Clearing hold over at its end time')).toBeVisible();
  });

  it.each([
    ['en', 'controlled', 0.67, 0.5, 'Bed deviation 0.67 mm, limit 0.5 (controlled measurement)'],
    ['en', 'quick', 1.2, 1, 'Bed deviation 1.20 mm, limit 1 (quick mesh)'],
    ['uk', 'controlled', 0.67, 0.5, 'Відхилення столу 0,67 мм, межа 0,5 (контрольне вимірювання)'],
    ['uk', 'quick', 1.2, 1, 'Відхилення столу 1,20 мм, межа 1 (швидка сітка)'],
  ] as const)(
    'gives the bed numbers of a warning in %s (%s)',
    async (language, kind, deviationMm, limitMm, expected) => {
      activateLocale(language);
      renderNotifications(
        serve(
          [
            notification({
              id: idFor(8, 1),
              kind: 'printer_warning',
              printerName: 'Mittens',
              reason: 'bed_out_of_level',
              bed: { kind, deviationMm, limitMm },
            }),
          ],
          { language },
        ),
      );
      expect(await screen.findByText(expected)).toBeVisible();
    },
  );

  it('names the day of a hold end that is not today', async () => {
    renderNotifications(
      serve([
        notification({
          id: idFor(8, 1),
          kind: 'clearing_hold_set',
          printerId: null,
          printerName: '',
          hold: { by: 'whiskers', note: 'open day', endsAt: '2026-10-28T09:00:00.000Z' },
          createdAt: '2026-10-26T23:01:00.000Z',
        }),
      ]),
    );
    const list = await screen.findByRole('region', { name: 'Notification list' });
    expect(
      await within(list).findByText('Clearing on hold until Wed 09:00, set by whiskers: open day'),
    ).toBeVisible();
  });

  it('collapses repeats of the same kind for the same printer within a day', async () => {
    renderNotifications(serve([...mittensFailed, tiger]));

    const list = await screen.findByRole('region', { name: 'Notification list' });
    const row = await within(list).findByRole('link', { name: /^Mittens/ });
    expect(within(list).getAllByRole('link', { name: /^Mittens/ })).toHaveLength(1);
    expect(row).toHaveTextContent('Print failed');
    expect(row).toHaveTextContent('×3');
    expect(row).toHaveTextContent('23:30');
  });

  it('marks what it shows as read on opening and keeps it marked new for this visit', async () => {
    const fetch = serve([oreo, luna, ginger, tiger]);
    renderNotifications(fetch);

    await waitFor(() =>
      expect(readCalls(fetch)).toEqual([
        {
          method: 'POST',
          path: '/api/notifications/read',
          body: { ids: [oreo.id, luna.id, ginger.id] },
        },
      ]),
    );
    await waitFor(() => expect(notificationLinks('Notifications')).toHaveLength(2));
    const list = screen.getByRole('region', { name: 'Notification list' });
    expect(within(list).getByRole('link', { name: /^Oreo.*new/ })).toBeInTheDocument();
    expect(within(list).queryByText(/Tiger.*new/)).toBeNull();
    expect(screen.getByText('3 new')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Mark/ })).toBeNull();
  });

  it('waits until the page is in view before it marks anything read', async () => {
    visibility = 'hidden';
    const fetch = serve([oreo, tiger]);
    renderNotifications(fetch);

    const list = await screen.findByRole('region', { name: 'Notification list' });
    await waitFor(() => expect(list).toHaveTextContent('Oreo'));
    expect(readCalls(fetch)).toEqual([]);

    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    await waitFor(() => expect(readCalls(fetch)).toHaveLength(1));
  });

  it('says when it could not mark the notifications as read and tries again on request', async () => {
    const fetch = serve([oreo], { readStatus: 500 });
    renderNotifications(fetch);
    const user = userEvent.setup();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not mark the notifications as read.',
    );
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(readCalls(fetch)).toHaveLength(2));
  });

  it('groups days and shows times in my time zone', async () => {
    // At 18:00 UTC today it was already 23:30 in Kolkata; there it is now 05:13 the next morning.
    const evening = { ...gingerRead, createdAt: '2026-10-26T18:00:00.000Z' };
    const read = { ...oreo, readAt: '2026-10-26T23:42:00.000Z' };
    renderNotifications(serve([read, evening], { timeZone: 'Asia/Kolkata' }));

    const list = await screen.findByRole('region', { name: 'Notification list' });
    await waitFor(() => expect(list).toHaveTextContent('23:30'));
    expect(list.textContent).toMatch(/^Today.*Oreo.*05:11.*Yesterday.*Ginger.*23:30$/);
  });

  it('groups by the day of my time zone, whatever zone the browser is in', async () => {
    // Now is 23:43 UTC on the 26th. The process, and so the browser, runs in Pacific/Kiritimati
    // (UTC+14), where both notifications fall on the 27th. The user's own zone is Etc/GMT-3, three
    // hours ahead of UTC (the sign is inverted): there it is 02:43 on the 27th, Ginger came at 23:30
    // the day before and Oreo at 00:30 today. The days must follow the user's zone.
    vi.stubEnv('TZ', 'Pacific/Kiritimati');
    try {
      const lateEvening = { ...gingerRead, createdAt: '2026-10-26T20:30:00.000Z' };
      const pastMidnight = {
        ...oreo,
        readAt: '2026-10-26T23:42:00.000Z',
        createdAt: '2026-10-26T21:30:00.000Z',
      };
      renderNotifications(serve([pastMidnight, lateEvening], { timeZone: 'Etc/GMT-3' }));

      const list = await screen.findByRole('region', { name: 'Notification list' });
      await waitFor(() => expect(list).toHaveTextContent('23:30'));
      expect(list.textContent).toMatch(/^Today.*Oreo.*00:30.*Yesterday.*Ginger.*23:30$/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([
    [1, '1 нове'],
    [3, '3 нові'],
    [5, '5 нових'],
  ])('counts %i new notifications with the Ukrainian plural', async (count, text) => {
    activateLocale('uk');
    const unread = [oreo, luna, ginger, ...mittensFailed].slice(0, count);
    renderNotifications(serve([...unread, tiger], { language: 'uk' }));
    expect(await screen.findByText(text)).toBeInTheDocument();
  });
});
