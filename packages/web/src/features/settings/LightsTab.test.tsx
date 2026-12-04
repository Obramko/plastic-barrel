import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import type { SharedLight } from '../../app/lightDescriptors.ts';
import {
  BED_DEFAULTS,
  fakeFetch,
  LIGHT_DEFAULTS,
  me,
  printer,
  TEST_NOW,
} from '../../test/fixtures.ts';

const clock = new FakeClock(TEST_NOW);

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const FARM = {
  language: 'en',
  timeZone: 'UTC',
  visitToleranceMin: 20,
  visitIntervalMin: 0,
  visitIdleAllowance: 0,
  clearMinS: 15,
  chooseTogetherMin: 10,
  clearMaxS: 90,
  notificationGroupS: 30,
  closedMessages: 'leave',
  hostTemperatureLimitC: 80,
  mcuTemperatureLimitC: 80,
  onMyWayTimeoutMin: 30,
  deliveryLogDays: 90,
  configBackupIntervalH: 24,
  configBackupKeepVersions: 50,
  fileBackendImage: 'disk',
  fileBackendConfig: 'database',
  fileReserveMiB: 1024,
  coolingMin: 0,
  offlineNotifyMin: 5,
  linkLossIdleS: 60,
  linkLossPrintingMin: 10,
  leftOnWarnMin: 60,
  pausedHotNozzle: 'warn',
  visitCallGatherMin: 5,
  visitNextNearMin: 15,
  visitCallTurnMin: 10,
  freePrintersNoticeMin: 5,
  visitLights: 'on',
  visitNozzleHeat: 'off',
  ...BED_DEFAULTS,
  ...LIGHT_DEFAULTS,
};

const WHISKERS = printer({ id: '00000000-0000-4000-8000-000000000001', name: 'Whiskers' });
const SOCKS = printer({ id: '00000000-0000-4000-8000-000000000002', name: 'Socks' });
const TIGER = printer({ id: '00000000-0000-4000-8000-000000000003', name: 'Tiger' });

const RACK_STRIP: SharedLight = {
  id: '00000000-0000-4000-8000-0000000000a1',
  name: 'Rack strip',
  kind: 'wled_http',
  params: { address: '192.168.1.20' },
  cameras: [],
  tuning: {},
  printerIds: [WHISKERS.id, SOCKS.id],
  drivingPrinterId: null,
};

const TABLE_LAMP: SharedLight = {
  id: '00000000-0000-4000-8000-0000000000a2',
  name: 'Table lamp',
  kind: 'moonraker_power',
  params: { device: 'table_lamp' },
  cameras: [],
  tuning: {},
  printerIds: [TIGER.id, WHISKERS.id],
  drivingPrinterId: TIGER.id,
};

const admin = me({
  username: 'tom',
  roles: ['admin'],
  permissions: ['lights.manage', 'printers.view', 'settings.manage'],
});

interface Options {
  permissions?: string[];
  shared?: SharedLight[];
  /** Answers a save of a shared light with this refusal. */
  refuse?: { status: number; body: unknown };
}

function serve({
  permissions = admin.permissions,
  shared = [RACK_STRIP, TABLE_LAMP],
  refuse,
}: Options = {}) {
  let farm: Record<string, unknown> = { ...FARM };
  let lights = [...shared];
  const settings = () => ({ farm, mine: {}, effective: farm });
  return fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') return { status: 200, body: { ...admin, permissions } };
    if (path === '/api/settings') return { status: 200, body: settings() };
    if (method === 'PUT' && path === '/api/settings/farm') {
      farm = { ...farm, ...(body as object) };
      return { status: 200, body: settings() };
    }
    if (path === '/api/printers') return { status: 200, body: [WHISKERS, SOCKS, TIGER] };
    if (path === '/api/places') return { status: 200, body: [] };
    if (path === '/api/shared-lights' && method === 'GET') return { status: 200, body: lights };
    if (path === '/api/shared-lights' && method === 'POST') {
      if (refuse !== undefined) return refuse;
      const created = {
        id: '00000000-0000-4000-8000-0000000000a3',
        cameras: [],
        tuning: {},
        drivingPrinterId: null,
        ...(body as object),
      } as unknown as SharedLight;
      lights = [...lights, created];
      return { status: 201, body: created };
    }
    if (path.startsWith('/api/shared-lights/') && method === 'PUT') {
      const id = path.split('/').at(-1);
      lights = lights.map((light) => (light.id === id ? { ...light, ...(body as object) } : light));
      return { status: 200, body: lights.find((light) => light.id === id) };
    }
    if (path.startsWith('/api/shared-lights/') && method === 'DELETE') {
      const id = path.split('/').at(-1);
      lights = lights.filter((light) => light.id !== id);
      return { status: 204 };
    }
    if (path.endsWith('/light-candidates')) {
      return {
        status: 200,
        body: {
          pins: [],
          leds: [],
          macros: [],
          devices: [{ name: 'table_lamp', type: 'gpio', lockedWhilePrinting: false }],
          strips: null,
        },
      };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

function renderAt(path: string, fetch: typeof globalThis.fetch) {
  render(
    <App fetch={fetch} clock={clock} history={createMemoryHistory({ initialEntries: [path] })} />,
  );
}

describe('the Lights tab of the farm settings', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('the shared tab is hidden without lights.manage', async () => {
    renderAt('/settings', serve({ permissions: ['printers.view', 'settings.manage'] }));
    await screen.findByRole('tab', { name: 'General' });
    expect(screen.queryByRole('tab', { name: 'Lights' })).toBeNull();
  });

  it('opens General instead of a Lights tab the person may not use', async () => {
    renderAt('/settings?tab=lights', serve({ permissions: ['printers.view', 'settings.manage'] }));
    expect(await screen.findByRole('form', { name: 'Farm settings' })).toBeInTheDocument();
  });

  it('shows the shared lights with what they are and which printers they serve', async () => {
    renderAt('/settings?tab=lights', serve());
    const list = await screen.findByRole('list', { name: 'Shared lights' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('Rack strip');
    expect(rows[0]).toHaveTextContent('WLED over HTTP, 192.168.1.20');
    expect(rows[0]).toHaveTextContent('Serves Whiskers, Socks');
    expect(rows[1]).toHaveTextContent('Moonraker power device, table_lamp, through Tiger');
  });

  it('farm light defaults save through the farm settings', async () => {
    const fetch = serve();
    renderAt('/settings?tab=lights', fetch);
    const user = userEvent.setup();
    const form = await screen.findByRole('form', { name: 'Light defaults' });

    expect(within(form).getByRole('radio', { name: /Manager only/ })).toBeChecked();
    const delay = within(form).getByRole('textbox', { name: 'Turn-on delay, s' });
    expect(delay).toHaveValue('2');
    await user.clear(delay);
    await user.type(delay, '3');
    const auto = within(form).getByRole('radiogroup', { name: 'Auto light' });
    await user.click(within(auto).getByRole('radio', { name: 'On' }));
    await user.click(within(form).getByRole('radio', { name: /Enforced by the manager/ }));
    await user.click(within(form).getByRole('button', { name: 'Save light defaults' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { lightAuto: 'on', lightOnDelayS: 3, lightControl: 'enforced' },
      }),
    );
    expect(await within(form).findByRole('status')).toHaveTextContent('Saved.');
  });

  it('lights the printers for a visit by default, and saves it off', async () => {
    const fetch = serve();
    renderAt('/settings?tab=lights', fetch);
    const user = userEvent.setup();
    const form = await screen.findByRole('form', { name: 'Light defaults' });
    const visit = within(form).getByRole('radiogroup', { name: 'Light the printers for a visit' });
    expect(within(visit).getByRole('radio', { name: 'On' })).toBeChecked();
    await user.click(within(visit).getByRole('radio', { name: 'Off' }));
    await user.click(within(form).getByRole('button', { name: 'Save light defaults' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { visitLights: 'off' },
      }),
    );
  });

  it('offers who controls the light with a line for each value', async () => {
    renderAt('/settings?tab=lights', serve());
    const form = await screen.findByRole('form', { name: 'Light defaults' });
    const together = within(form).getByRole('radio', { name: /Together with the printer/ });
    expect(together).toHaveAccessibleDescription(
      'The manager turns on a light it finds off and off again afterwards, and leaves one the printer turned on.',
    );
    const manager = within(form).getByRole('radio', { name: /Manager only/ });
    expect(manager).toHaveAccessibleName(/Default/);
    expect(manager).toHaveAccessibleDescription(
      'The manager owns the light, so it is off when nobody looks.',
    );
    expect(
      within(form).getByRole('radio', { name: /Enforced by the manager/ }),
    ).toHaveAccessibleDescription(
      'The manager also checks every 30 seconds and corrects the light.',
    );
  });

  it('does not send the light defaults with the General form', async () => {
    const fetch = serve();
    renderAt('/settings', fetch);
    const user = userEvent.setup();
    const form = await screen.findByRole('form', { name: 'Farm settings' });
    const offline = within(form).getByRole('textbox', {
      name: 'Lost connection without a check, idle printer (seconds)',
    });
    await user.clear(offline);
    await user.type(offline, '7');
    await user.click(within(form).getByRole('button', { name: 'Save farm settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { linkLossIdleS: 7 },
      }),
    );
  });

  it('adds a shared light with the printers it serves and the one that switches it', async () => {
    const fetch = serve({ shared: [] });
    renderAt('/settings?tab=lights', fetch);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Add a light' }));
    await user.type(screen.getByRole('textbox', { name: 'Light name' }), 'Window lamp');
    await user.click(screen.getByRole('button', { name: /Kind/ }));
    await user.click(await screen.findByRole('option', { name: 'Moonraker power device' }));
    await user.click(screen.getByRole('checkbox', { name: 'Socks' }));
    await user.click(screen.getByRole('checkbox', { name: 'Tiger' }));
    // The printer that switches it is one of those it serves, the first picked by default.
    expect(screen.getByRole('button', { name: /Printer that switches it/ })).toHaveTextContent(
      'Socks',
    );
    await user.click(screen.getByRole('button', { name: /Printer that switches it/ }));
    await user.click(await screen.findByRole('option', { name: 'Tiger' }));
    await user.type(screen.getByRole('combobox', { name: 'Power device' }), 'window_lamp');
    await user.click(screen.getByRole('button', { name: 'Add light' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: '/api/shared-lights',
        body: {
          name: 'Window lamp',
          kind: 'moonraker_power',
          params: { device: 'window_lamp' },
          cameras: [],
          tuning: {},
          printerIds: [SOCKS.id, TIGER.id],
          drivingPrinterId: TIGER.id,
        },
      }),
    );
    expect(await screen.findByRole('list', { name: 'Shared lights' })).toHaveTextContent(
      'Window lamp',
    );
  });

  it('a refused address shows its message by the field', async () => {
    renderAt(
      '/settings?tab=lights',
      serve({
        shared: [],
        refuse: {
          status: 400,
          body: {
            error: 'lamp.example is 8.8.8.8, outside the private networks',
            code: 'light_address_refused',
          },
        },
      }),
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Add a light' }));
    await user.type(screen.getByRole('textbox', { name: 'Light name' }), 'Window lamp');
    await user.click(screen.getByRole('button', { name: /Kind/ }));
    await user.click(await screen.findByRole('option', { name: 'WLED over HTTP' }));
    await user.click(screen.getByRole('checkbox', { name: 'Whiskers' }));
    const address = screen.getByRole('textbox', { name: 'Address' });
    await user.type(address, 'lamp.example');
    await user.click(screen.getByRole('button', { name: 'Add light' }));
    expect(
      await screen.findByText('lamp.example is 8.8.8.8, outside the private networks'),
    ).toBeInTheDocument();
    expect(address).toBeInvalid();
  });

  it('asks for a printer before it adds a light', async () => {
    const fetch = serve({ shared: [] });
    renderAt('/settings?tab=lights', fetch);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Add a light' }));
    await user.type(screen.getByRole('textbox', { name: 'Light name' }), 'Window lamp');
    await user.click(screen.getByRole('button', { name: 'Add light' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Pick at least one printer.');
    expect(fetch.calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('changes and deletes a shared light', async () => {
    const fetch = serve();
    renderAt('/settings?tab=lights', fetch);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Edit Rack strip' }));
    const name = screen.getByRole('textbox', { name: 'Light name' });
    expect(name).toHaveValue('Rack strip');
    expect(screen.getByRole('textbox', { name: 'Address' })).toHaveValue('192.168.1.20');
    await user.clear(name);
    await user.type(name, 'Shelf strip');
    await user.click(screen.getByRole('button', { name: 'Save light' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: `/api/shared-lights/${RACK_STRIP.id}`,
        body: {
          name: 'Shelf strip',
          kind: 'wled_http',
          params: { address: '192.168.1.20' },
          cameras: [],
          tuning: {},
          printerIds: [WHISKERS.id, SOCKS.id],
          drivingPrinterId: null,
        },
      }),
    );

    await user.click(await screen.findByRole('button', { name: 'Delete Table lamp' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Delete light' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'DELETE',
        path: `/api/shared-lights/${TABLE_LAMP.id}`,
        body: undefined,
      }),
    );
  });
});
