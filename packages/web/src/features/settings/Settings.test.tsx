import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import type { Me } from '../../app/api.ts';
import { BED_DEFAULTS, fakeFetch, LIGHT_DEFAULTS, me, TEST_NOW } from '../../test/fixtures.ts';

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
  clearMaxS: 90,
  notificationGroupS: 30,
  closedMessages: 'leave',
  hostTemperatureLimitC: 80,
  mcuTemperatureLimitC: 80,
  onMyWayTimeoutMin: 30,
  configBackupIntervalH: 24,
  configBackupKeepVersions: 50,
  fileBackendImage: 'disk',
  fileBackendConfig: 'database',
  fileReserveMiB: 1024,
  coolingMin: 0,
  offlineNotifyMin: 5,
  leftOnWarnMin: 60,
  stockFeature: 'on',
  ...BED_DEFAULTS,
  ...LIGHT_DEFAULTS,
};

const admin = me({
  username: 'tom',
  roles: ['admin'],
  permissions: [
    'notifications.view',
    'printers.manage',
    'printers.operate',
    'printers.view',
    'roles.manage',
    'settings.manage',
    'users.manage',
  ],
});

interface Options {
  user?: Me;
  farm?: Record<string, unknown>;
  mine?: Record<string, unknown>;
  /** Effective values that differ from the overrides on top of the farm values. */
  effective?: Record<string, unknown>;
  /** Answers every settings change with this error. */
  refuse?: { status: number; error: string };
}

function serve({
  user = admin,
  farm: farmChanges = {},
  mine: initialMine = {},
  effective: adjusted = {},
  refuse,
}: Options = {}) {
  let farm: Record<string, unknown> = { ...FARM, ...farmChanges };
  let mine: Record<string, unknown> = { ...initialMine };
  const settings = () => ({ farm, mine, effective: { ...farm, ...mine, ...adjusted } });
  return fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/settings') return { status: 200, body: settings() };
    if (method === 'PUT' && path.startsWith('/api/settings/')) {
      if (refuse !== undefined) return { status: refuse.status, body: { error: refuse.error } };
      const changes = body as Record<string, unknown>;
      if (path === '/api/settings/farm') farm = { ...farm, ...changes };
      else {
        mine = { ...mine, ...changes };
        for (const [key, value] of Object.entries(changes)) if (value === null) delete mine[key];
      }
      return { status: 200, body: settings() };
    }
    if (path === '/api/notifications') return { status: 200, body: [] };
    if (path === '/api/tokens') return { status: 200, body: [] };
    if (path === '/api/channel-links/mine') return { status: 200, body: [] };
    if (path === '/api/printers' || path === '/api/places') return { status: 200, body: [] };
    return { status: 404, body: { error: 'Not found' } };
  });
}

function renderAt(path: string, fetch: typeof globalThis.fetch) {
  render(
    <App fetch={fetch} clock={clock} history={createMemoryHistory({ initialEntries: [path] })} />,
  );
}

describe('settings', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('groups setup in the sidebar and keeps the account at the bottom', async () => {
    renderAt('/', serve());
    const menu = await screen.findByRole('complementary', { name: 'Main menu' });
    const setup = await within(menu).findByRole('navigation', { name: 'Setup' });
    expect(
      within(setup)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Printers and places', 'Printer models', 'Access', 'Farm settings']);
    expect(within(setup).getByRole('link', { name: 'Printers and places' })).toHaveAttribute(
      'href',
      '/farm/edit',
    );
    expect(within(menu).getByRole('link', { name: /tom/ })).toHaveAttribute('href', '/account');
    // The language lives on the account page now, not in the sidebar.
    expect(within(menu).queryByRole('radiogroup', { name: 'Language' })).toBeNull();
  });

  it('gives every sidebar link a 44 px tap target', async () => {
    renderAt('/', serve());
    const menu = await screen.findByRole('complementary', { name: 'Main menu' });
    await within(menu).findByRole('navigation', { name: 'Setup' });
    for (const nav of within(menu).getAllByRole('navigation')) {
      for (const link of within(nav).getAllByRole('link')) expect(link).toHaveClass('min-h-11');
    }
  });

  it('calls the setup group «Керування» in Ukrainian, apart from the settings pages', async () => {
    renderAt('/settings', serve({ farm: { language: 'uk' } }));
    const menu = await screen.findByRole('complementary', { name: 'Головне меню' });
    const setup = await within(menu).findByRole('navigation', { name: 'Керування' });
    expect(within(setup).getByRole('link', { name: 'Налаштування ферми' })).toBeInTheDocument();
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Налаштування ферми' }),
    ).toBeInTheDocument();
  });

  it('hides farm settings from a viewer without settings.manage', async () => {
    renderAt('/settings', serve({ user: me() }));
    expect(await screen.findByRole('heading', { name: 'Farm settings' })).toBeInTheDocument();
    expect(await screen.findByText(/the settings\.manage permission/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save farm settings' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Farm settings' })).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Setup' })).toBeNull();
  });

  // Typing into the time zone list is slow in jsdom when every worker is busy.
  it('saves the farm settings and says so', async () => {
    const fetch = serve();
    renderAt('/settings', fetch);
    const user = userEvent.setup();

    const form = await screen.findByRole('form', { name: 'Farm settings' });
    expect(
      within(form).getByText(/how long a visit may wait for more printers/i),
    ).toBeInTheDocument();
    expect(within(form).getByText(/never call people more often than this/i)).toBeInTheDocument();

    const tolerance = within(form).getByRole('textbox', { name: 'Visit tolerance (minutes)' });
    await user.clear(tolerance);
    await user.type(tolerance, '35');
    const interval = within(form).getByRole('textbox', {
      name: 'Minimum time between visits (minutes)',
    });
    await user.clear(interval);
    await user.type(interval, '60');
    const zone = within(form).getByRole('combobox', { name: 'Time zone' });
    await user.clear(zone);
    await user.type(zone, 'kolk');
    await user.click(await screen.findByRole('option', { name: /Asia\/Kolkata/ }));
    await user.click(within(form).getByRole('radio', { name: 'Українська' }));
    await user.click(within(form).getByRole('button', { name: 'Save farm settings' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: {
          language: 'uk',
          timeZone: 'Asia/Kolkata',
          visitToleranceMin: 35,
          visitIntervalMin: 60,
        },
      }),
    );
    expect(await within(form).findByRole('status')).toHaveTextContent('Збережено');
  }, 15_000);

  it('sets how many printers may stand idle for the farm', async () => {
    const fetch = serve();
    renderAt('/settings', fetch);
    const user = userEvent.setup();

    const form = await screen.findByRole('form', { name: 'Farm settings' });
    expect(form).toHaveTextContent(
      'How many printers may stand idle before anyone is called. Anyone can still go for them.',
    );
    const idle = within(form).getByRole('textbox', { name: 'Printers allowed to stand idle' });
    await user.clear(idle);
    await user.type(idle, '2');
    await user.click(within(form).getByRole('button', { name: 'Save farm settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { visitIdleAllowance: 2 },
      }),
    );
  });

  it('sets what channels do with messages already sent, for the farm', async () => {
    const fetch = serve();
    renderAt('/settings', fetch);
    const user = userEvent.setup();

    const form = await screen.findByRole('form', { name: 'Farm settings' });
    const closed = within(form).getByRole('radiogroup', { name: 'Messages already sent' });
    expect(
      within(closed)
        .getAllByRole('radio')
        .map((radio) => radio.closest('label')?.textContent),
    ).toEqual(['Leave as sent', 'Mark as closed']);
    expect(within(closed).getByRole('radio', { name: 'Leave as sent' })).toBeChecked();
    expect(closed).toHaveAccessibleDescription(
      'A notification stops being current when, for example, the plate is cleared. Choose whether a channel leaves the messages it already sent or marks that line as closed. Telegram supports both.',
    );
    await user.click(within(closed).getByRole('radio', { name: 'Mark as closed' }));
    await user.click(within(form).getByRole('button', { name: 'Save farm settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { closedMessages: 'mark' },
      }),
    );
  });

  it('names the closed message choice in Ukrainian', async () => {
    renderAt('/settings', serve({ farm: { language: 'uk' } }));
    const form = await screen.findByRole('form', { name: 'Налаштування ферми' });
    const closed = within(form).getByRole('radiogroup', { name: 'Уже надіслані повідомлення' });
    expect(
      within(closed)
        .getAllByRole('radio')
        .map((radio) => radio.closest('label')?.textContent),
    ).toEqual(['Залишати як є', 'Позначати закритими']);
    expect(closed).toHaveAccessibleDescription(
      'Сповіщення стає неактуальним, наприклад, коли друк знято. Оберіть, чи канал залишає вже надіслані повідомлення, чи позначає цей рядок закритим. Telegram підтримує обидва варіанти.',
    );
  });

  it('sets the temperatures at which printer boards count as overheating', async () => {
    const fetch = serve();
    renderAt('/settings', fetch);
    const user = userEvent.setup();

    const form = await screen.findByRole('form', { name: 'Farm settings' });
    const host = within(form).getByRole('textbox', { name: 'Host board warning temperature (°C)' });
    const mcu = within(form).getByRole('textbox', { name: 'MCU board warning temperature (°C)' });
    await user.clear(host);
    await user.type(host, '75');
    await user.clear(mcu);
    await user.type(mcu, '90');
    await user.click(within(form).getByRole('button', { name: 'Save farm settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { hostTemperatureLimitC: 75, mcuTemperatureLimitC: 90 },
      }),
    );
  }, 15_000);

  it('sets the shortest and longest time to clear a printer for the farm', async () => {
    const fetch = serve();
    renderAt('/settings', fetch);
    const user = userEvent.setup();

    const form = await screen.findByRole('form', { name: 'Farm settings' });
    expect(form).toHaveTextContent(
      'with 9 printers waiting and 60 seconds each, 9 minutes before the last print ends',
    );
    expect(form).toHaveTextContent('so it never promises a start too early');
    // Both ends are one setting (ADR 0013), grouped under one name and one description.
    const range = within(form).getByRole('group', { name: 'Clearing time per printer (seconds)' });
    expect(range).toHaveAccessibleDescription(
      'How long a person takes to clear one printer. Some people are faster, so it is a range.',
    );
    const shortest = within(range).getByRole('textbox', { name: 'Shortest' });
    const longest = within(range).getByRole('textbox', { name: 'Longest' });
    expect(shortest).toHaveValue('15');
    expect(longest).toHaveValue('90');
    await user.clear(shortest);
    await user.type(shortest, '20');
    await user.clear(longest);
    await user.type(longest, '120');
    await user.click(within(form).getByRole('button', { name: 'Save farm settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { clearMinS: 20, clearMaxS: 120 },
      }),
    );
  }, 15_000);

  it('sets how long someone on their way has before everyone is reminded again', async () => {
    const fetch = serve();
    renderAt('/settings', fetch);
    const user = userEvent.setup();

    const form = await screen.findByRole('form', { name: 'Farm settings' });
    const timeout = within(form).getByRole('textbox', {
      name: 'Time to arrive after “I’m going” (minutes)',
    });
    await user.clear(timeout);
    await user.type(timeout, '45');
    await user.click(within(form).getByRole('button', { name: 'Save farm settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { onMyWayTimeoutMin: 45 },
      }),
    );
  }, 15_000);

  it('sets how long a plate cools before it is ready to clear', async () => {
    const fetch = serve();
    renderAt('/settings', fetch);
    const user = userEvent.setup();

    const form = await screen.findByRole('form', { name: 'Farm settings' });
    const cooling = within(form).getByRole('textbox', {
      name: 'Cooling before clearing (minutes)',
    });
    await waitFor(() => expect(cooling).toHaveValue('0'));
    await user.clear(cooling);
    await user.type(cooling, '15');
    await user.click(within(form).getByRole('button', { name: 'Save farm settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { coolingMin: 15 },
      }),
    );
  }, 15_000);

  it('shows the left-on threshold on the farm settings page', async () => {
    const fetch = serve();
    renderAt('/settings', fetch);
    const user = userEvent.setup();

    const form = await screen.findByRole('form', { name: 'Farm settings' });
    const leftOn = within(form).getByRole('textbox', {
      name: 'Report a printer left on after (minutes)',
    });
    await waitFor(() => expect(leftOn).toHaveValue('60'));
    expect(leftOn).toHaveAccessibleDescription(/The manager switches nothing off itself\./);
    await user.clear(leftOn);
    await user.type(leftOn, '90');
    await user.click(within(form).getByRole('button', { name: 'Save farm settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { leftOnWarnMin: 90 },
      }),
    );
  }, 15_000);

  describe('the bed level check', () => {
    const farmPuts = (fetch: ReturnType<typeof serve>) =>
      fetch.calls.filter((call) => call.method === 'PUT' && call.path === '/api/settings/farm');

    it('opens with one switch and shows the rest once the check is on', async () => {
      const fetch = serve();
      renderAt('/settings?tab=maintenance', fetch);
      const user = userEvent.setup();
      const form = await screen.findByRole('form', { name: 'Maintenance settings' });
      const bed = within(form).getByRole('group', { name: 'Bed level' });
      expect(within(bed).getAllByRole('radiogroup')).toHaveLength(1);
      expect(within(bed).queryByLabelText('Measurement command')).toBeNull();

      await user.click(within(bed).getByRole('radio', { name: 'On' }));
      expect(within(bed).getByLabelText('Measurement command')).toHaveValue(
        'BED_MESH_CALIBRATE PROFILE=plastic_barrel',
      );
      expect(within(bed).getByLabelText('Controlled limit L (mm)')).toHaveValue('0.5');
      await user.click(within(form).getByRole('button', { name: 'Save maintenance settings' }));
      await waitFor(() =>
        expect(farmPuts(fetch)).toContainEqual({
          method: 'PUT',
          path: '/api/settings/farm',
          body: { bedCheck: 'on' },
        }),
      );
    }, 15_000);

    it('reads an unset quick limit as 2 × L and saves 0.8 when it is typed', async () => {
      const fetch = serve({ farm: { bedCheck: 'on' } });
      renderAt('/settings?tab=maintenance', fetch);
      const user = userEvent.setup();
      const form = await screen.findByRole('form', { name: 'Maintenance settings' });
      const quick = within(form).getByLabelText('Quick limit (mm)');
      expect(quick).toHaveValue('');
      expect(quick).toHaveAttribute('placeholder', '2 × L (1.00 mm)');
      await user.type(quick, '0.8');
      await user.click(within(form).getByRole('button', { name: 'Save maintenance settings' }));
      await waitFor(() =>
        expect(farmPuts(fetch)).toContainEqual({
          method: 'PUT',
          path: '/api/settings/farm',
          body: { bedQuickLimitMm: 0.8 },
        }),
      );
    }, 15_000);

    it('saves 0 for a forced measurement that is turned off and for a measurement at the next plate', async () => {
      const fetch = serve({ farm: { bedCheck: 'on', bedForceDays: 30, bedTempC: 80 } });
      renderAt('/settings?tab=maintenance', fetch);
      const user = userEvent.setup();
      const form = await screen.findByRole('form', { name: 'Maintenance settings' });
      await user.click(
        within(within(form).getByRole('radiogroup', { name: 'Forced measurement' })).getByRole(
          'radio',
          { name: 'Off' },
        ),
      );
      await user.click(
        within(within(form).getByRole('radiogroup', { name: 'Measurement temperature' })).getByRole(
          'radio',
          { name: 'As the next plate' },
        ),
      );
      await user.click(within(form).getByRole('button', { name: 'Save maintenance settings' }));
      await waitFor(() =>
        expect(farmPuts(fetch)).toContainEqual({
          method: 'PUT',
          path: '/api/settings/farm',
          body: { bedForceDays: 0, bedTempC: 0 },
        }),
      );
    }, 15_000);

    it('shows the message of an invalid command and does not save', async () => {
      const fetch = serve({ farm: { bedCheck: 'on' } });
      renderAt('/settings?tab=maintenance', fetch);
      const user = userEvent.setup();
      const form = await screen.findByRole('form', { name: 'Maintenance settings' });
      const command = within(form).getByLabelText('Measurement command');
      await user.clear(command);
      await user.paste('BED_MESH_CALIBRATE PROFILE=plastic_barrel\nG28');
      expect(
        within(form).getByText(
          'Line 2: only named commands such as BED_MESH_CALIBRATE, no raw G-code.',
        ),
      ).toBeVisible();
      await user.click(within(form).getByRole('button', { name: 'Save maintenance settings' }));
      expect(command).toHaveFocus();
      expect(farmPuts(fetch)).toEqual([]);
    }, 15_000);

    it('speaks Ukrainian with the terms of the check', async () => {
      renderAt('/settings?tab=maintenance', serve({ farm: { bedCheck: 'on', language: 'uk' } }));
      const form = await screen.findByRole('form', { name: 'Налаштування обслуговування' });
      const bed = within(form).getByRole('group', { name: 'Рівень столу' });
      expect(within(bed).getByRole('radiogroup', { name: 'Перевірка рівня столу' })).toBeVisible();
      expect(
        within(bed).getByRole('radiogroup', { name: 'Автоматичне контрольне вимірювання' }),
      ).toBeVisible();
      expect(within(bed).getByLabelText('Межа швидкої сітки (мм)')).toHaveAttribute(
        'placeholder',
        '2 × L (1,00 мм)',
      );
    }, 15_000);

    it('keeps the check off the General tab and in a Maintenance tab the address names', async () => {
      renderAt('/settings', serve());
      const user = userEvent.setup();
      const tabs = await screen.findByRole('tablist', { name: 'Farm settings' });
      expect(
        within(tabs)
          .getAllByRole('tab')
          .map((tab) => tab.textContent),
      ).toEqual([
        'General',
        'Maintenance',
        'Personalisation',
        'Locations',
        'Scheduler',
        'Power',
        'External services',
        'Files',
      ]);
      const general = await screen.findByRole('form', { name: 'Farm settings' });
      expect(within(general).queryByRole('group', { name: 'Bed level' })).toBeNull();

      await user.click(within(tabs).getByRole('tab', { name: 'Maintenance' }));
      expect(await screen.findByRole('form', { name: 'Maintenance settings' })).toBeVisible();
      expect(screen.getByRole('group', { name: 'Bed level' })).toBeVisible();
      expect(screen.queryByRole('form', { name: 'Farm settings' })).toBeNull();
    }, 15_000);

    it('opens the Maintenance tab from ?tab=maintenance', async () => {
      renderAt('/settings?tab=maintenance', serve());
      const tabs = await screen.findByRole('tablist', { name: 'Farm settings' });
      expect(within(tabs).getByRole('tab', { name: 'Maintenance' })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      const form = await screen.findByRole('form', { name: 'Maintenance settings' });
      expect(within(form).getByRole('group', { name: 'Bed level' })).toBeVisible();
    }, 15_000);

    it('saves only the bed level values from the Maintenance tab', async () => {
      const fetch = serve();
      renderAt('/settings?tab=maintenance', fetch);
      const user = userEvent.setup();
      const form = await screen.findByRole('form', { name: 'Maintenance settings' });
      expect(within(form).getByRole('button', { name: 'Save maintenance settings' })).toBeVisible();
      expect(within(form).queryByLabelText('Cooling before clearing (minutes)')).toBeNull();
      await user.click(within(form).getByRole('radio', { name: 'On' }));
      await user.click(within(form).getByRole('button', { name: 'Save maintenance settings' }));
      await waitFor(() =>
        expect(farmPuts(fetch)).toEqual([
          { method: 'PUT', path: '/api/settings/farm', body: { bedCheck: 'on' } },
        ]),
      );
    }, 15_000);

    it('names the tab and the form in Ukrainian', async () => {
      renderAt('/settings?tab=maintenance', serve({ farm: { language: 'uk' } }));
      const tabs = await screen.findByRole('tablist', { name: 'Налаштування ферми' });
      expect(within(tabs).getByRole('tab', { name: 'Обслуговування' })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      expect(
        await screen.findByRole('button', { name: 'Зберегти налаштування обслуговування' }),
      ).toBeVisible();
    }, 15_000);
  });

  it('sets the backups of configuration files and where new files are stored', async () => {
    const fetch = serve();
    renderAt('/settings', fetch);
    const user = userEvent.setup();

    const form = await screen.findByRole('form', { name: 'Farm settings' });
    const interval = within(form).getByRole('textbox', {
      name: 'Configuration backup interval (hours)',
    });
    const keep = within(form).getByRole('textbox', {
      name: 'Configuration versions kept per file',
    });
    const storage = within(form).getByRole('group', { name: 'Storage' });
    const pictures = within(storage).getByRole('radiogroup', {
      name: 'Where new pictures are stored',
    });
    const backups = within(storage).getByRole('radiogroup', {
      name: 'Where new configuration backups are stored',
    });
    expect(within(pictures).getByRole('radio', { name: 'On the disk' })).toBeChecked();
    expect(within(backups).getByRole('radio', { name: 'In the database' })).toBeChecked();
    expect(storage).toHaveAccessibleDescription(/apply to new files only/);
    const reserve = within(storage).getByRole('textbox', { name: 'Free space to keep (MiB)' });
    expect(reserve).toHaveValue('1,024');
    expect(storage).toHaveTextContent(
      'Uploads are refused when the disk would have less free space than this, so the database and logs never run out of room.',
    );

    await user.clear(interval);
    await user.type(interval, '12');
    await user.clear(keep);
    await user.type(keep, '20');
    await user.click(within(pictures).getByRole('radio', { name: 'In the database' }));
    await user.clear(reserve);
    await user.type(reserve, '512');
    await user.click(within(form).getByRole('button', { name: 'Save farm settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: {
          configBackupIntervalH: 12,
          configBackupKeepVersions: 20,
          fileBackendImage: 'database',
          fileReserveMiB: 512,
        },
      }),
    );
  }, 15_000);

  it('says when the farm’s clearing time does not apply to me because of my own', async () => {
    renderAt(
      '/account?tab=visits',
      serve({
        farm: { clearMaxS: 60 },
        mine: { clearMinS: 120 },
        effective: { clearMaxS: 120 },
      }),
    );
    const form = await screen.findByRole('form', { name: 'Visit settings' });
    const range = within(form).getByRole('group', { name: 'Clearing time per printer (seconds)' });
    const longest = within(range).getByRole('textbox', { name: 'Longest' });
    await waitFor(() => expect(longest).toHaveValue('120'));
    expect(form).toHaveTextContent('120 seconds applies to you, to fit your own clearing time.');
    expect(form).toHaveTextContent('Follows the farm: 60 seconds');
  });

  it('names the clearing time per printer in Ukrainian', async () => {
    renderAt('/account?tab=visits', serve({ mine: { language: 'uk' } }));
    const form = await screen.findByRole('form', { name: 'Налаштування обходів' });
    const range = await within(form).findByRole('group', {
      name: 'Тривалість зняття одного принтера (секунди)',
    });
    expect(within(range).getByRole('textbox', { name: 'Найкоротша' })).toBeInTheDocument();
    expect(within(range).getByRole('textbox', { name: 'Найдовша' })).toBeInTheDocument();
  });

  it('lets me allow my own number of idle printers and go back to the farm’s', async () => {
    const fetch = serve({ farm: { visitIdleAllowance: 1 }, mine: { visitIdleAllowance: 3 } });
    renderAt('/account?tab=visits', fetch);
    const user = userEvent.setup();

    const form = await screen.findByRole('form', { name: 'Visit settings' });
    const idle = within(form).getByRole('textbox', { name: 'Printers allowed to stand idle' });
    await waitFor(() => expect(idle).toHaveValue('3'));
    expect(form).toHaveTextContent('The farm’s value: 1 printer');
    await user.click(within(form).getByRole('button', { name: 'Use the farm’s idle allowance' }));
    expect(idle).toHaveValue('1');
    await user.click(within(form).getByRole('button', { name: 'Save my settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/mine',
        body: { visitIdleAllowance: null },
      }),
    );
  });

  it('explains the idle allowance in Ukrainian', async () => {
    renderAt(
      '/account?tab=visits',
      serve({ mine: { language: 'uk' }, farm: { visitIdleAllowance: 5 } }),
    );
    const form = await screen.findByRole('form', { name: 'Налаштування обходів' });
    await waitFor(() => expect(form).toHaveTextContent('Як на фермі: 5 принтерів'));
    expect(
      within(form).getByRole('textbox', { name: 'Скільки принтерів може простоювати' }),
    ).toBeInTheDocument();
    expect(form).toHaveTextContent(
      'Скільки принтерів може простоювати, перш ніж когось покличуть. Піти до них може будь-хто.',
    );
  });

  it('shows why the server refused the farm settings', async () => {
    renderAt(
      '/settings',
      serve({ refuse: { status: 400, error: 'visitToleranceMin is too big' } }),
    );
    const user = userEvent.setup();

    const form = await screen.findByRole('form', { name: 'Farm settings' });
    const window = within(form).getByRole('textbox', {
      name: 'Grouping window (seconds)',
    });
    await user.clear(window);
    await user.type(window, '45');
    await user.click(within(form).getByRole('button', { name: 'Save farm settings' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent(
      'visitToleranceMin is too big',
    );
  });

  it('shows the farm value next to mine and clears my override on request', async () => {
    const fetch = serve({ mine: { visitToleranceMin: 45 } });
    renderAt('/account?tab=visits', fetch);
    const user = userEvent.setup();

    const form = await screen.findByRole('form', { name: 'Visit settings' });
    const tolerance = within(form).getByRole('textbox', { name: 'Visit tolerance (minutes)' });
    await waitFor(() => expect(tolerance).toHaveValue('45'));
    expect(form).toHaveTextContent('The farm’s value: 20 minutes');
    expect(form).toHaveTextContent('Follows the farm: 0 minutes');

    const reset = within(form).getByRole('button', { name: 'Use the farm’s visit tolerance' });
    // Speech input users say what they see, so the name holds the visible text (WCAG 2.5.3).
    expect(reset).toHaveTextContent('Use the farm’s visit tolerance');
    await user.click(reset);
    expect(tolerance).toHaveValue('20');
    await user.click(within(form).getByRole('button', { name: 'Save my settings' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/mine',
        body: { visitToleranceMin: null },
      }),
    );
    expect(await within(form).findByRole('status')).toHaveTextContent('Saved');
    expect(
      within(form).queryByRole('button', { name: 'Use the farm’s visit tolerance' }),
    ).toBeNull();
  });

  it('names languages in full and switches the app after saving mine', async () => {
    const fetch = serve();
    renderAt('/account', fetch);
    const user = userEvent.setup();

    const form = await screen.findByRole('form', { name: 'General settings' });
    expect(
      within(form)
        .getAllByRole('radio')
        .map((radio) => radio.closest('label')?.textContent),
    ).toEqual(['English', 'Українська']);
    await user.click(within(form).getByRole('radio', { name: 'Українська' }));
    await user.click(within(form).getByRole('button', { name: 'Save my settings' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/mine',
        body: { language: 'uk' },
      }),
    );
    await waitFor(() => expect(document.documentElement.lang).toBe('uk'));
    expect(await screen.findByRole('form', { name: 'Загальні налаштування' })).toHaveTextContent(
      'Значення ферми: English',
    );
  });

  it('counts minutes with Ukrainian plurals', async () => {
    renderAt(
      '/account?tab=visits',
      serve({
        farm: { visitToleranceMin: 21, visitIntervalMin: 22 },
        mine: { language: 'uk', visitIntervalMin: 5 },
      }),
    );
    const form = await screen.findByRole('form', { name: 'Налаштування обходів' });
    await waitFor(() => expect(form).toHaveTextContent('Як на фермі: 21 хвилина'));
    expect(form).toHaveTextContent('Значення ферми: 22 хвилини');
  });

  it('lists the setup pages for the phone under More', async () => {
    renderAt('/more', serve());
    expect(await screen.findByRole('heading', { level: 1, name: 'Menu' })).toBeInTheDocument();
    const setup = screen.getAllByRole('navigation', { name: 'Setup' }).at(-1) as HTMLElement;
    expect(
      within(setup)
        .getAllByRole('link')
        .map((link) => link.getAttribute('href')),
    ).toEqual(['/farm/edit', '/printer-models', '/access', '/settings']);
    const sections = screen.getAllByRole('navigation', { name: 'Sections' });
    const bottom = sections.at(-1) as HTMLElement;
    expect(within(bottom).getByRole('link', { name: 'More' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('switches stock off under Features, and the menu loses Stock at once', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderAt('/settings', fetch);
    const features = await screen.findByRole('form', { name: 'Features' });
    const menu = screen.getByRole('complementary', { name: 'Main menu' });
    await waitFor(() =>
      expect(within(menu).getByRole('link', { name: 'Stock' })).toBeInTheDocument(),
    );
    const stock = within(features).getByRole('switch', { name: 'Stock' });
    expect(stock).toBeChecked();
    await user.click(stock);
    await user.click(within(features).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { stockFeature: 'off' },
      }),
    );
    await waitFor(() => expect(within(menu).queryByRole('link', { name: 'Stock' })).toBeNull());
  });
});
