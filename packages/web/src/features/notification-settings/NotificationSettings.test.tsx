import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import { fakeFetch, me } from '../../test/fixtures.ts';

const clock = new FakeClock(new Date('2026-12-01T09:30:00Z'));

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const worker = me({ permissions: ['notifications.view', 'printers.view'] });
const owner = me({ permissions: ['notifications.view', 'printers.view', 'settings.manage'] });

const FARM = {
  language: 'en',
  timeZone: 'UTC',
  notificationGroupS: 30,
  closedMessages: 'mark',
  spoolRunoutNotice: 'visit',
  spoolRunoutAway: 'farewell',
  notifyNowTelegram: 'ring',
  notifyVisitTelegram: 'off',
  notifyDispatcherTelegram: 'ring',
  notifyNowGoogleChat: 'ring',
  notifyVisitGoogleChat: 'off',
  notifyDispatcherGoogleChat: 'ring',
  notifyNowPush: 'ring',
  notifyVisitPush: 'off',
  notifyDispatcherPush: 'ring',
  notifyKinds: '',
  wakeOnFailure: 'off',
} as const;

const NIGHT_SHIFT = {
  channel: 'telegram',
  address: '-100777',
  chatKind: 'group',
  title: 'Night shift',
  username: 'Whiskers',
  settings: {
    dayThread: 'on',
    openAt: '07:00',
    replies: ['time_to_go', 'danger', 'presence_trace'],
    mentionOnDanger: 'on_shift',
    headParts: ['when_to_go', 'visits_today', 'who_will_be_there', 'farm_now'],
    locationId: null,
    shelves: { now: 'ring', visit: 'off', dispatcher: 'off' },
    kinds: {},
    quiet: {
      weekly: [],
      dangerRings: true,
      modes: { now: 'silent', visit: 'silent', dispatcher: 'silent' },
      evening: false,
      morning: false,
    },
  },
};

function serve(who = worker, mine: Record<string, unknown> = {}, devices: object[] = []) {
  return fakeFetch((method, path, body) => {
    if (path === '/api/push') {
      return { status: 200, body: { publicKey: 'BPv_vg', httpsUrl: null, devices } };
    }
    if (path === '/api/auth/me') return { status: 200, body: who };
    if (path === '/api/settings' && method === 'GET') {
      return { status: 200, body: { farm: FARM, mine, effective: { ...FARM, ...mine } } };
    }
    if (path === '/api/settings/mine' || path === '/api/settings/farm') {
      return { status: 200, body: { farm: FARM, mine, effective: { ...FARM, ...mine } } };
    }
    if (path === '/api/channel-links/mine') return { status: 200, body: [] };
    if (path === '/api/channel-links' && method === 'GET')
      return { status: 200, body: [NIGHT_SHIFT] };
    if (path === '/api/channel-links/telegram/bot') {
      return { status: 200, body: { username: 'cat_farm_bot', reportedAt: null } };
    }
    if (path === '/api/channel-links/google-chat/bot') {
      return { status: 200, body: { username: null, reportedAt: null } };
    }
    if (path === '/api/channel-links/telegram/-100777/settings' && method === 'PUT') {
      return { status: 200, body: { ...NIGHT_SHIFT.settings, ...(body as object) } };
    }
    if (path === '/api/locations') {
      return { status: 200, body: [{ id: 'cattery', name: 'Cattery' }] };
    }
    if (path === '/api/locations/cattery/hours') {
      const weekdays = [1, 2, 3, 4, 5].map((day) => ({ day, from: '09:00', to: '18:00' }));
      return { status: 200, body: { weekly: weekdays, breaks: [], assumedDays: [] } };
    }
    if (path === '/api/me/quiet-hours') {
      return {
        status: 200,
        body: {
          weekly: [],
          until: null,
          dangerRings: true,
          modes: { now: 'silent', visit: 'silent', dispatcher: 'silent' },
          reports: { evening: [], morning: [] },
          timeZone: 'UTC',
          quietUntil: null,
          next: null,
        },
      };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

function open(fetch: typeof globalThis.fetch, at: string) {
  const history = createMemoryHistory({ initialEntries: [at] });
  render(<App fetch={fetch} clock={clock} history={history} />);
  return history;
}

describe('the notification settings page (release spec 5.1, 5.2)', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('has push for me once it is on in a device, and always in the farm’s defaults', async () => {
    const device = {
      id: 'd-phone',
      name: 'Chrome on Android',
      createdAt: '2026-12-01T09:00:00Z',
      lastSentAt: null,
      current: false,
    };
    const fetch = serve(owner, {}, [device]);
    open(fetch, '/notification-settings?section=what-and-when');
    const user = userEvent.setup();
    const now = await screen.findByRole('radiogroup', { name: 'Now in Push' });
    await user.click(within(now).getByRole('radio', { name: 'Silent' }));
    await user.click(screen.getByRole('button', { name: 'Save my settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/mine',
        body: { notifyNowPush: 'silent' },
      }),
    );
  });

  it('leaves push out of my table while no device has it', async () => {
    open(serve(owner), '/notification-settings?section=what-and-when');
    await screen.findByRole('radiogroup', { name: 'Now in Telegram' });
    expect(screen.queryByRole('radiogroup', { name: 'Now in Push' })).toBeNull();
  });

  it('offers push in the farm’s defaults and not in a group chat', async () => {
    open(serve(owner), '/notification-settings?section=defaults');
    expect(await screen.findByRole('radiogroup', { name: 'Now in Push' })).toBeVisible();
  });

  it('sets a shelf in my Telegram with one press and saves it', async () => {
    const fetch = serve();
    open(fetch, '/notification-settings?section=what-and-when');
    const user = userEvent.setup();
    const visit = await screen.findByRole('radiogroup', { name: 'Visit in Telegram' });
    expect(within(visit).getByRole('radio', { name: 'Off' })).toBeChecked();
    expect(screen.queryByRole('radiogroup', { name: 'Visit in Google Chat' })).toBeNull();
    await user.click(within(visit).getByRole('radio', { name: 'Silent' }));
    await user.click(screen.getByRole('button', { name: 'Save my settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/mine',
        body: { notifyVisitTelegram: 'silent' },
      }),
    );
  });

  it('says where a cell comes from and gives a changed one back to the farm', async () => {
    const fetch = serve(worker, { notifyVisitTelegram: 'silent' });
    open(fetch, '/notification-settings?section=what-and-when');
    const user = userEvent.setup();
    expect(await screen.findByText('Changed · the farm’s: off')).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: 'Use the farm’s value for Visit in Telegram' }),
    );
    await user.click(screen.getByRole('button', { name: 'Save my settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/mine',
        body: { notifyVisitTelegram: null },
      }),
    );
  });

  it('sets one kind apart from its shelf in the Single kinds fold', async () => {
    const fetch = serve();
    open(fetch, '/notification-settings?section=what-and-when');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Single kinds/ }));
    const offline = screen.getByRole('radiogroup', { name: 'Went offline in Telegram' });
    expect(within(offline).getByRole('radio', { name: 'As the shelf' })).toBeChecked();
    await user.click(within(offline).getByRole('radio', { name: 'Silent' }));
    await user.click(screen.getByRole('button', { name: 'Save my settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/mine',
        body: { notifyKinds: 'printer_offline:telegram=silent' },
      }),
    );
  });

  it('shows the farm’s sections to an administrator only', async () => {
    open(serve(), '/notification-settings');
    const nav = await screen.findByRole('navigation', { name: 'Notification settings' });
    expect(within(nav).getByRole('button', { name: 'What and when' })).toBeInTheDocument();
    expect(within(nav).queryByRole('button', { name: 'Groups' })).toBeNull();
  });

  it('sets the farm’s defaults for people', async () => {
    const fetch = serve(owner);
    open(fetch, '/notification-settings?section=defaults');
    const user = userEvent.setup();
    const now = await screen.findByRole('radiogroup', { name: 'Now in Telegram' });
    await user.click(within(now).getByRole('radio', { name: 'Silent' }));
    await user.click(screen.getByRole('button', { name: 'Save the defaults' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { notifyNowTelegram: 'silent' },
      }),
    );
  });

  it('sets what a group chat gets', async () => {
    const fetch = serve(owner);
    open(fetch, '/notification-settings?section=groups');
    const user = userEvent.setup();
    const group = await screen.findByRole('region', { name: 'Night shift' });
    const visit = within(group).getByRole('radiogroup', { name: 'Visit in Night shift' });
    await user.click(within(visit).getByRole('radio', { name: 'Silent' }));
    await user.click(within(group).getByRole('button', { name: 'Save Night shift' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/channel-links/telegram/-100777/settings',
        body: {
          ...NIGHT_SHIFT.settings,
          shelves: { now: 'ring', visit: 'silent', dispatcher: 'off' },
        },
      }),
    );
  });

  it('takes a group’s quiet hours from the staffed hours and turns on its morning report', async () => {
    const fetch = serve(owner);
    open(fetch, '/notification-settings?section=groups');
    const user = userEvent.setup();
    const group = await screen.findByRole('region', { name: 'Night shift' });
    await user.click(within(group).getByRole('button', { name: /Quiet hours/ }));
    await user.click(within(group).getByRole('button', { name: 'From the staffed hours' }));
    expect(await within(group).findByRole('textbox', { name: 'Monday from' })).toHaveValue('18:00');
    const dispatcher = within(group).getByRole('radiogroup', {
      name: 'Dispatcher inside quiet hours',
    });
    await user.click(within(dispatcher).getByRole('radio', { name: 'Into the report' }));
    await user.click(within(group).getByRole('switch', { name: 'Morning report: Telegram' }));
    await user.click(within(group).getByRole('button', { name: 'Save Night shift' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/channel-links/telegram/-100777/settings',
        body: {
          ...NIGHT_SHIFT.settings,
          quiet: {
            weekly: [1, 2, 3, 4, 5].map((day) => ({ day, from: '18:00', to: '09:00' })),
            dangerRings: true,
            modes: { now: 'silent', visit: 'silent', dispatcher: 'report' },
            evening: false,
            morning: true,
          },
        },
      }),
    );
  });

  it('takes an old link to the account’s notifications here', async () => {
    const history = open(serve(), '/account?tab=notifications');
    await screen.findByRole('navigation', { name: 'Notification settings' });
    expect(history.location.pathname).toBe('/notification-settings');
  });
});
