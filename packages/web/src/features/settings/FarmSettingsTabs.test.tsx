import { DEFAULT_SETTINGS, FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import { fakeFetch, me, PRODUCTION_VIEWS, TEST_NOW } from '../../test/fixtures.ts';

/** The tabs other than General whose code has loaded. */
const loaded = vi.hoisted(() => new Set<string>());

vi.mock('./Personalisation.tsx', async (actual) => {
  loaded.add('personalisation');
  return await actual();
});
vi.mock('./LightsTab.tsx', async (actual) => {
  loaded.add('lights');
  return await actual();
});
vi.mock('../locations/LocationsPanel.tsx', async (actual) => {
  loaded.add('locations');
  return await actual();
});
vi.mock('./SchedulerSettings.tsx', async (actual) => {
  loaded.add('scheduler');
  return await actual();
});
vi.mock('./PowerSettings.tsx', async (actual) => {
  loaded.add('power');
  return await actual();
});
vi.mock('./ExternalServices.tsx', async (actual) => {
  loaded.add('external-services');
  return await actual();
});
vi.mock('./FilesSettings.tsx', async (actual) => {
  loaded.add('files');
  return await actual();
});
vi.mock('./BedLevelSettings.tsx', async (actual) => {
  loaded.add('maintenance');
  return await actual();
});
vi.mock('./system/SystemTab.tsx', async (actual) => {
  loaded.add('system');
  return await actual();
});

const clock = new FakeClock(TEST_NOW);

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const admin = me({
  username: 'tom',
  roles: ['admin'],
  permissions: [
    ...PRODUCTION_VIEWS,
    'settings.manage',
    'lights.manage',
    'system.view',
    'logs.manage',
  ],
});

/** The lists the tabs read; an empty farm has nothing in them. */
const LISTS = new Set([
  '/api/notifications',
  '/api/printers',
  '/api/places',
  '/api/locations',
  '/api/power-sources',
  '/api/lights',
  '/api/schedules/exceptions',
]);

function serve(fromEnvironment: Record<string, unknown> = {}) {
  let farm: Record<string, unknown> = { ...DEFAULT_SETTINGS, ...fromEnvironment };
  const settings = () => ({
    farm,
    mine: {},
    effective: farm,
    fromEnvironment: Object.keys(fromEnvironment),
  });
  return fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') return { status: 200, body: admin };
    if (path === '/api/settings') return { status: 200, body: settings() };
    if (method === 'PUT' && path === '/api/settings/farm') {
      farm = { ...farm, ...(body as Record<string, unknown>) };
      return { status: 200, body: settings() };
    }
    if (path === '/api/external-services') {
      return { status: 200, body: { services: [], spoolman: null, printers: [] } };
    }
    if (path === '/api/files/repack') return { status: 200, body: { count: 0 } };
    if (method === 'GET' && LISTS.has(path)) return { status: 200, body: [] };
    return { status: 404, body: { error: 'Not found' } };
  });
}

function renderAt(path: string, fetch = serve()) {
  render(
    <App fetch={fetch} clock={clock} history={createMemoryHistory({ initialEntries: [path] })} />,
  );
  return fetch;
}

const farmPuts = (fetch: ReturnType<typeof serve>) =>
  fetch.calls.filter((call) => call.method === 'PUT' && call.path === '/api/settings/farm');

/** Each tab other than General: its address, its name and something only it shows. */
const TABS = [
  {
    id: 'maintenance',
    name: 'Maintenance',
    shows: () => screen.findByRole('form', { name: 'Maintenance settings' }),
  },
  {
    id: 'personalisation',
    name: 'Personalisation',
    shows: () => screen.findByRole('form', { name: 'Personalisation' }),
  },
  {
    id: 'lights',
    name: 'Lights',
    shows: () => screen.findByRole('form', { name: 'Light defaults' }),
  },
  {
    id: 'locations',
    name: 'Locations',
    shows: () => screen.findByText(/A location is a site with its own clock/),
  },
  {
    id: 'scheduler',
    name: 'Scheduler',
    shows: () => screen.findByRole('navigation', { name: 'Scheduler settings' }),
  },
  {
    id: 'power',
    name: 'Power',
    shows: () => screen.findByRole('button', { name: 'Power sources' }),
  },
  {
    id: 'external-services',
    name: 'External services',
    shows: () => screen.findByRole('navigation', { name: 'External services' }),
  },
  {
    id: 'files',
    name: 'Files',
    shows: () => screen.findByRole('navigation', { name: 'Parts of the file settings' }),
  },
  {
    id: 'system',
    name: 'System',
    shows: () => screen.findByRole('navigation', { name: 'Parts of the system tab' }),
  },
] as const;

describe('the farm settings tabs', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('the General tab shows without loading the other tabs', async () => {
    renderAt('/settings');
    expect(await screen.findByRole('form', { name: 'Farm settings' })).toBeVisible();
    expect([...loaded]).toEqual([]);
  });

  for (const tab of TABS) {
    it(`opens ${tab.name} from ?tab=${tab.id}`, async () => {
      renderAt(`/settings?tab=${tab.id}`);
      const tabs = await screen.findByRole('tablist', { name: 'Farm settings' });
      expect(within(tabs).getByRole('tab', { name: tab.name })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      expect(await tab.shows()).toBeVisible();
    }, 15_000);

    it(`opens ${tab.name} with a click`, async () => {
      renderAt('/settings');
      const user = userEvent.setup();
      const tabs = await screen.findByRole('tablist', { name: 'Farm settings' });
      await user.click(within(tabs).getByRole('tab', { name: tab.name }));
      expect(await tab.shows()).toBeVisible();
    }, 15_000);
  }

  it('shows a public address the server’s environment sets, and saving leaves it alone', async () => {
    const fetch = renderAt('/settings', serve({ publicUrl: 'https://farm.catfarm.example' }));
    const user = userEvent.setup();
    const address = await screen.findByRole('textbox', { name: 'Public address' });
    expect(address).toHaveValue('https://farm.catfarm.example');
    expect(address).toBeDisabled();
    expect(screen.getByText(/The server’s environment sets this address/)).toBeInTheDocument();
    const offline = screen.getByRole('textbox', {
      name: /Lost connection without a check, idle printer/,
    });
    await user.clear(offline);
    await user.type(offline, '7');
    await user.click(screen.getByRole('button', { name: 'Save farm settings' }));
    await waitFor(() => expect(farmPuts(fetch)).toHaveLength(1));
    expect(farmPuts(fetch)[0]?.body).not.toHaveProperty('publicUrl');
  }, 15_000);

  it('saves only the Scheduler tab’s values from it', async () => {
    const fetch = renderAt('/settings?tab=scheduler');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Print start' }));
    const preheat = await screen.findByRole('textbox', { name: 'Bed pre-heat time (minutes)' });
    await user.clear(preheat);
    await user.type(preheat, '7');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(farmPuts(fetch)).toHaveLength(1));
    expect(farmPuts(fetch)[0]?.body).toEqual({ preheatMin: 7 });
  }, 15_000);

  it('saves only the Files tab’s values from it', async () => {
    const fetch = renderAt('/settings?tab=files');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Configuration backups' }));
    const keep = await screen.findByRole('textbox', { name: /versions/i });
    await user.clear(keep);
    await user.type(keep, '30');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(farmPuts(fetch)).toHaveLength(1));
    expect(farmPuts(fetch)[0]?.body).toEqual({ configBackupKeepVersions: 30 });
  }, 15_000);
});
