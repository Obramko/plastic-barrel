import { DEFAULT_SETTINGS, FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import { fakeFetch, me, TEST_NOW } from '../../test/fixtures.ts';

const clock = new FakeClock(TEST_NOW);
const FARM_SCREEN = '00000000-0000-4000-8000-0000000000b1';
const SCREEN_ID = '00000000-0000-4000-8000-0000000000c1';

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

beforeEach(() => vi.stubGlobal('WebSocket', SilentSocket));
afterEach(() => vi.unstubAllGlobals());

const role = (name: string, isAdmin = false, label?: string) => ({
  name,
  labels: label === undefined ? {} : { en: label },
  permissions: isAdmin ? [] : ['printers.view'],
  isAdmin,
  builtin: ['admin', 'operator', 'viewer', 'kiosk'].includes(name),
  userCount: 0,
  kioskCount: 0,
});

const kiosk = (overrides: object = {}) => ({
  id: FARM_SCREEN,
  name: 'Farm screen',
  kind: 'touch',
  roles: ['kiosk'],
  shows: null,
  createdAt: TEST_NOW.toISOString(),
  screens: [
    {
      id: SCREEN_ID,
      name: 'By the rack',
      connectedBy: 'whiskers',
      connectedAt: TEST_NOW.toISOString(),
      lastSeenAt: new Date(TEST_NOW.getTime() - 60_000).toISOString(),
    },
  ],
  ...overrides,
});

const ADMIN = me({
  roles: ['admin'],
  permissions: ['kiosks.manage', 'settings.manage', 'users.manage'],
});
const KEEPER = me({ roles: ['screen_keepers'], permissions: ['kiosks.manage'] });

function serve(user = ADMIN, kiosks = [kiosk()]) {
  let list = kiosks;
  return fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/settings') {
      return {
        status: 200,
        body: { farm: DEFAULT_SETTINGS, mine: {}, effective: DEFAULT_SETTINGS },
      };
    }
    if (method === 'GET' && path === '/api/kiosks') return { status: 200, body: list };
    if (method === 'GET' && path === '/api/kiosks/count')
      return { status: 200, body: { count: list.length } };
    if (method === 'GET' && path === '/api/roles') {
      return {
        status: 200,
        body: [
          role('admin', true),
          role('operator'),
          role('kiosk', false, 'Kiosk'),
          role('cat_wrangler', false, 'Cat wrangler'),
        ],
      };
    }
    if (method === 'GET' && path === '/api/users') return { status: 200, body: [] };
    if (method === 'GET' && path.endsWith('/settings') && path.startsWith('/api/kiosks/')) {
      return { status: 200, body: { own: {}, effective: DEFAULT_SETTINGS } };
    }
    if (method === 'POST' && path === '/api/kiosks') {
      const made = kiosk({
        id: '00000000-0000-4000-8000-0000000000b2',
        ...(body as object),
        screens: [],
      });
      list = [...list, made];
      return { status: 201, body: made };
    }
    if (method === 'POST' && path === `/api/kiosks/${FARM_SCREEN}/codes`) {
      return {
        status: 201,
        body: {
          code: '48312706',
          expiresAt: new Date(clock.now().getTime() + 600_000).toISOString(),
        },
      };
    }
    if (method === 'DELETE' && path === `/api/kiosks/${FARM_SCREEN}/screens/${SCREEN_ID}`) {
      list = list.map((item) => ({ ...item, screens: [] }));
      return { status: 204 };
    }
    if (method === 'GET' && path === '/api/kiosk/pairings/K7M2QXB9RT') {
      return {
        status: 200,
        body: { expiresAt: new Date(clock.now().getTime() + 600_000).toISOString() },
      };
    }
    if (method === 'POST' && path === '/api/kiosk/pairings/K7M2QXB9RT/approve')
      return { status: 204 };
    if (
      path.startsWith('/api/locations') ||
      path.startsWith('/api/places') ||
      path === '/api/printers'
    ) {
      return { status: 200, body: [] };
    }
    return { status: 404 };
  });
}

const open = (fetch: typeof globalThis.fetch, at: string) =>
  render(
    <App fetch={fetch} clock={clock} history={createMemoryHistory({ initialEntries: [at] })} />,
  );

describe('Farm settings → Kiosks', () => {
  it('lists the kiosks and their screens, one seen a minute ago online now', async () => {
    open(serve(), '/settings?tab=kiosks');
    expect(await screen.findByText('Farm screen')).toBeVisible();
    expect(await screen.findByText('Touch screen · Kiosk')).toBeVisible();
    expect(screen.getByText('By the rack')).toBeVisible();
    expect(screen.getByText(/online now/)).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Every kiosk' })).toBeVisible();
  });

  it('disconnect asks first, then takes the screen away', async () => {
    const fetch = serve();
    open(fetch, '/settings?tab=kiosks');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Disconnect' }));
    const ask = await screen.findByRole('dialog', { name: 'Disconnect “By the rack”?' });
    expect(fetch.calls.some((call) => call.method === 'DELETE')).toBe(false);
    await user.click(within(ask).getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(screen.queryByText('By the rack')).toBeNull());
  });

  it('a new kiosk starts with the kiosk role ticked, and no admin role is offered', async () => {
    const fetch = serve();
    open(fetch, '/settings?tab=kiosks');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Add a kiosk' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a kiosk' });
    expect(await within(dialog).findByRole('checkbox', { name: 'Kiosk' })).toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: 'Cat wrangler' })).not.toBeChecked();
    expect(within(dialog).queryByRole('checkbox', { name: /Admin/i })).toBeNull();
    await user.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Window board');
    await user.click(within(dialog).getByRole('radio', { name: /Display board/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Add the kiosk' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: '/api/kiosks',
        body: { name: 'Window board', kind: 'board', roles: ['kiosk'], shows: null },
      }),
    );
  });

  it('connect a screen shows an 8-digit code', async () => {
    open(serve(), '/settings?tab=kiosks');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Connect a screen' }));
    const dialog = await screen.findByRole('dialog', { name: 'A new screen for “Farm screen”' });
    expect(await within(dialog).findByText('4831 2706')).toBeVisible();
    expect(within(dialog).getByText('4 8 3 1 2 7 0 6')).toBeInTheDocument();
  });

  it('someone who manages kiosks alone sees Farm settings with only the Kiosks tab', async () => {
    open(serve(KEEPER), '/settings');
    expect(await screen.findByRole('tab', { name: 'Kiosks' })).toBeVisible();
    expect(screen.queryByRole('tab', { name: 'General' })).toBeNull();
    expect(await screen.findByText('Farm screen')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Farm settings' })).toBeVisible();
  });

  it('the tab is not there without kiosks.manage', async () => {
    open(serve(me({ roles: ['admin'], permissions: ['settings.manage'] })), '/settings');
    expect(await screen.findByRole('tab', { name: 'General' })).toBeVisible();
    expect(screen.queryByRole('tab', { name: 'Kiosks' })).toBeNull();
  });

  it('the Access page says how many kiosks there are and where they are managed', async () => {
    open(serve(), '/access');
    expect(await screen.findByText(/Kiosks: 1\. They are managed in/)).toBeVisible();
  });
});

describe('connecting a screen from a phone', () => {
  it('connects the screen as the chosen kiosk under a name', async () => {
    const fetch = serve();
    open(fetch, '/pair?code=K7M2QXB9RT');
    const user = userEvent.setup();
    expect(await screen.findByRole('radio', { name: /Farm screen/ })).toBeChecked();
    await user.type(screen.getByRole('textbox', { name: 'Screen name' }), 'Food bowl');
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    expect(await screen.findByRole('heading', { name: 'Screen connected' })).toBeVisible();
    expect(fetch.calls).toContainEqual({
      method: 'POST',
      path: '/api/kiosk/pairings/K7M2QXB9RT/approve',
      body: { kioskId: FARM_SCREEN, screenName: 'Food bowl' },
    });
  });

  it('tells a person without kiosks.manage who can connect a screen', async () => {
    open(serve(me()), '/pair?code=K7M2QXB9RT');
    expect(
      await screen.findByText('Only people allowed to manage kiosks can connect a screen.'),
    ).toBeVisible();
  });
});
