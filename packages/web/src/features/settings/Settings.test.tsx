import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import type { Me } from '../../app/api.ts';
import {
  BED_DEFAULTS,
  fakeFetch,
  LIGHT_DEFAULTS,
  me,
  PRODUCTION_VIEWS,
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
  printBlocksFeature: 'on',
  aiClientsFeature: 'off',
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
  visitNoticeDelayMin: 15,
  spoolRunoutNotice: 'visit',
  spoolRunoutAway: 'farewell',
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

const admin = me({
  username: 'tom',
  roles: ['admin'],
  permissions: [
    ...PRODUCTION_VIEWS,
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
  /** Farm values someone else changed by the time a save is answered. */
  changedElsewhere?: Record<string, unknown>;
}

function serve({
  user = admin,
  farm: farmChanges = {},
  mine: initialMine = {},
  effective: adjusted = {},
  refuse,
  changedElsewhere = {},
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
      if (path === '/api/settings/farm') farm = { ...farm, ...changes, ...changedElsewhere };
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
    ).toEqual([
      'Printers and places',
      'Printer condition',
      'Printer models',
      'Access',
      'Farm settings',
    ]);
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
    expect(
      await screen.findByText(
        'Farm settings need the settings.manage, kiosks.manage, system.view, logs.manage, farm.backup or farm.restore permission.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save farm settings' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Farm settings' })).toBeNull();
    // Of setup, a viewer has only printer condition.
    const setup = screen.getAllByRole('navigation', { name: 'Setup' })[0] as HTMLElement;
    expect(
      within(setup)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Printer condition']);
  });

  // Typing into the time zone list is slow in jsdom when every worker is busy.
  it('saves the farm settings and says so', async () => {
    const fetch = serve();
    renderAt('/settings', fetch);
    const user = userEvent.setup();

    const form = await screen.findByRole('form', { name: 'Farm settings' });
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
        },
      }),
    );
    expect(await within(form).findByRole('status')).toHaveTextContent('Збережено');
  }, 15_000);

  it('keeps nozzle heating for a visit off until the owner switches it on', async () => {
    const fetch = serve();
    renderAt('/settings', fetch);
    const user = userEvent.setup();
    const form = await screen.findByRole('form', { name: 'Farm settings' });
    const heat = within(form).getByRole('radiogroup', { name: 'Heat the nozzle for a visit' });
    expect(within(heat).getByRole('radio', { name: 'Off' })).toBeChecked();
    await user.click(within(heat).getByRole('radio', { name: 'On' }));
    await user.click(within(form).getByRole('button', { name: 'Save farm settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { visitNozzleHeat: 'on' },
      }),
    );
  });

  it('sets what channels do with messages already sent, for the farm', async () => {
    const fetch = serve();
    renderAt('/notification-settings?section=general', fetch);
    const user = userEvent.setup();

    const form = await screen.findByRole('form', { name: 'General notification settings' });
    const closed = within(form).getByRole('radiogroup', { name: 'Messages already sent' });
    expect(
      within(closed)
        .getAllByRole('radio')
        .map((radio) => radio.closest('label')?.textContent),
    ).toEqual(['Leave as sent', 'Mark as closed', 'Remove']);
    expect(within(closed).getByRole('radio', { name: 'Leave as sent' })).toBeChecked();
    expect(closed).toHaveAccessibleDescription(
      'A notification stops being current when, for example, the plate is cleared. A channel can leave the messages it already sent, mark that line as closed, or remove it: the line goes, a message with nothing left open goes, and a message with nothing to close goes a day after it was sent.',
    );
    await user.click(within(closed).getByRole('radio', { name: 'Remove' }));
    await user.click(within(form).getByRole('button', { name: 'Save farm settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { closedMessages: 'remove' },
      }),
    );
  });

  it('sets for the farm how people hear of a spool that will run out', async () => {
    const fetch = serve();
    renderAt('/notification-settings?section=general', fetch);
    const user = userEvent.setup();

    const form = await screen.findByRole('form', { name: 'General notification settings' });
    const visit = within(form).getByRole('radiogroup', {
      name: 'A spool that will run out before its print ends',
    });
    const away = within(form).getByRole('radiogroup', {
      name: 'A spool that will run out when nobody is there',
    });
    expect(within(visit).getByRole('radio', { name: /^Plan a visit for it/ })).toBeChecked();
    expect(within(away).getByRole('radio', { name: /^Quietly, in the farewell/ })).toBeChecked();
    // The farm has no level above it to follow.
    expect(within(form).queryByRole('radio', { name: /^As / })).toBeNull();
    await user.click(within(visit).getByRole('radio', { name: /^Name it with the plates/ }));
    await user.click(within(away).getByRole('radio', { name: /^At once, with a sound/ }));
    await user.click(within(form).getByRole('button', { name: 'Save farm settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { spoolRunoutNotice: 'line', spoolRunoutAway: 'at_once' },
      }),
    );
  });

  it('sets for the farm how long after the last work the next visit is told', async () => {
    const fetch = serve();
    renderAt('/notification-settings?section=general', fetch);
    const user = userEvent.setup();

    const form = await screen.findByRole('form', { name: 'General notification settings' });
    const delay = within(form).getByRole('textbox', {
      name: 'Message about the next visit after (minutes)',
    });
    await waitFor(() => expect(delay).toHaveValue('15'));
    expect(delay).toHaveAccessibleDescription(/0 turns the message off\./);
    await user.clear(delay);
    await user.type(delay, '0');
    await user.click(within(form).getByRole('button', { name: 'Save farm settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { visitNoticeDelayMin: 0 },
      }),
    );
  }, 15_000);

  it('sets for the farm when dispatchers hear of free printers, and 0 turns it off', async () => {
    const fetch = serve();
    renderAt('/notification-settings?section=general', fetch);
    const user = userEvent.setup();

    const form = await screen.findByRole('form', { name: 'General notification settings' });
    const after = within(form).getByRole('textbox', {
      name: 'Tell dispatchers of free printers after (minutes)',
    });
    await waitFor(() => expect(after).toHaveValue('5'));
    expect(after).toHaveAccessibleDescription(/0 turns it off\./);
    await user.clear(after);
    await user.type(after, '0');
    await user.click(within(form).getByRole('button', { name: 'Save farm settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { freePrintersNoticeMin: 0 },
      }),
    );
  }, 15_000);

  it('lets me time the next-visit message myself and go back to the farm’s', async () => {
    const fetch = serve({ farm: { visitNoticeDelayMin: 0 }, mine: { visitNoticeDelayMin: 5 } });
    renderAt('/notification-settings?section=what-and-when', fetch);
    const user = userEvent.setup();

    const form = await screen.findByRole('form', { name: 'Notification settings' });
    const delay = within(form).getByRole('textbox', {
      name: 'Message about the next visit after (minutes)',
    });
    await waitFor(() => expect(delay).toHaveValue('5'));
    expect(form).toHaveTextContent('The farm’s value: off');
    await user.click(within(form).getByRole('button', { name: 'Use the farm’s message delay' }));
    expect(delay).toHaveValue('0');
    await user.click(within(form).getByRole('button', { name: 'Save my settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/mine',
        body: { visitNoticeDelayMin: null },
      }),
    );
  });

  it('names the next-visit message in Ukrainian', async () => {
    renderAt('/notification-settings?section=what-and-when', serve({ mine: { language: 'uk' } }));
    const form = await screen.findByRole('form', { name: 'Налаштування сповіщень' });
    expect(
      within(form).getByRole('textbox', {
        name: 'Повідомлення про наступний обхід через (хвилини)',
      }),
    ).toBeInTheDocument();
    await waitFor(() => expect(form).toHaveTextContent('Як на фермі: 15 хвилин'));
  });

  it('names the closed message choice in Ukrainian', async () => {
    renderAt('/notification-settings?section=general', serve({ farm: { language: 'uk' } }));
    const form = await screen.findByRole('form', { name: 'Загальні налаштування сповіщень' });
    const closed = within(form).getByRole('radiogroup', { name: 'Уже надіслані повідомлення' });
    expect(
      within(closed)
        .getAllByRole('radio')
        .map((radio) => radio.closest('label')?.textContent),
    ).toEqual(['Залишати як є', 'Позначати закритими', 'Видаляти']);
    expect(closed).toHaveAccessibleDescription(
      'Сповіщення стає неактуальним, наприклад, коли друк знято. Канал може залишати вже надіслані повідомлення, позначати цей рядок закритим або видаляти його: зникає сам рядок, повідомлення, де нічого не лишилося відкритим, і через добу після надсилання повідомлення, в якому нема чого закривати.',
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

  it('sets the farm’s colour tolerance', async () => {
    const fetch = serve({ farm: { colourMatchDeltaE: 5 } });
    renderAt('/settings', fetch);
    const user = userEvent.setup();

    const form = await screen.findByRole('form', { name: 'Farm settings' });
    const tolerance = within(form).getByRole('textbox', { name: 'Colour tolerance (ΔE)' });
    await waitFor(() => expect(tolerance).toHaveValue('5'));
    await user.clear(tolerance);
    await user.type(tolerance, '7.5');
    await user.click(within(form).getByRole('button', { name: 'Save farm settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { colourMatchDeltaE: 7.5 },
      }),
    );
  }, 15_000);

  it('sets for the farm when the chat asks about the shift end', async () => {
    const fetch = serve({ farm: { shiftEndAskLeadMin: 180 } });
    renderAt('/notification-settings?section=general', fetch);
    const user = userEvent.setup();

    const form = await screen.findByRole('form', { name: 'General notification settings' });
    const lead = within(form).getByRole('textbox', {
      name: 'Ask until when a person stays, before the shift end (minutes)',
    });
    await waitFor(() => expect(lead).toHaveValue('180'));
    await user.clear(lead);
    await user.type(lead, '60');
    await user.click(within(form).getByRole('button', { name: 'Save farm settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { shiftEndAskLeadMin: 60 },
      }),
    );
  }, 15_000);

  it('lets me choose when the chat asks me about my shift end', async () => {
    const fetch = serve({ farm: { shiftEndAskLeadMin: 180 } });
    renderAt('/notification-settings?section=what-and-when', fetch);
    const user = userEvent.setup();

    const form = await screen.findByRole('form', { name: 'Notification settings' });
    const lead = within(form).getByRole('textbox', {
      name: 'Ask until when a person stays, before the shift end (minutes)',
    });
    await waitFor(() => expect(lead).toHaveValue('180'));
    expect(form).toHaveTextContent('Follows the farm: 180 minutes');
    await user.clear(lead);
    await user.type(lead, '45');
    await user.click(within(form).getByRole('button', { name: 'Save my settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/mine',
        body: { shiftEndAskLeadMin: 45 },
      }),
    );
  });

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
        'BED_MESH_CALIBRATE PROFILE=plastic_barrel ADAPTIVE=1',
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

    it('saves the cold pull temperatures and the manual reminder from the Maintenance tab', async () => {
      const fetch = serve({
        farm: { coldPullHotC: 250, coldPullColdC: 90, manualReminderMin: 30 },
      });
      renderAt('/settings?tab=maintenance', fetch);
      const user = userEvent.setup();
      const form = await screen.findByRole('form', { name: 'Maintenance settings' });
      const cold = within(form).getByRole('textbox', { name: 'Pull out at, °C' });
      expect(cold).toHaveValue('90');
      await user.clear(cold);
      await user.type(cold, '100');
      const reminder = within(form).getByRole('textbox', {
        name: 'Remind about a printer left in manual after (minutes)',
      });
      await user.clear(reminder);
      await user.type(reminder, '45');
      await user.click(within(form).getByRole('button', { name: 'Save maintenance settings' }));
      await waitFor(() =>
        expect(farmPuts(fetch).at(-1)?.body).toEqual({ coldPullColdC: 100, manualReminderMin: 45 }),
      );
    });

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

  describe('what left the General tab', () => {
    const farmPuts = (fetch: ReturnType<typeof serve>) =>
      fetch.calls.filter((call) => call.method === 'PUT' && call.path === '/api/settings/farm');

    it('keeps visits, clearing, print start and start cost off the General form', async () => {
      renderAt('/settings', serve());
      const form = await screen.findByRole('form', { name: 'Farm settings' });
      for (const name of [
        'Visit tolerance (minutes)',
        'Minimum time between visits (minutes)',
        'Printers allowed to stand idle',
        'Time to arrive after “I’m going” (minutes)',
        'Cooling before clearing (minutes)',
        'Bed pre-heat time (minutes)',
        'Start mesh time (minutes)',
        'Start cost',
      ]) {
        expect(within(form).queryByRole('textbox', { name })).toBeNull();
      }
      expect(
        within(form).queryByRole('group', { name: 'Clearing time per printer (seconds)' }),
      ).toBeNull();
    });

    it('the General form does not write back values another tab owns', async () => {
      const fetch = serve({
        farm: { spoolChangeMaxS: 300 },
        changedElsewhere: {
          visitToleranceMin: 45,
          clearMaxS: 200,
          coolingMin: 12,
          preheatMin: 7,
          onMyWayTimeoutMin: 50,
          spoolChangeMaxS: 500,
          startCost: 3,
        },
      });
      renderAt('/settings', fetch);
      const user = userEvent.setup();
      const form = await screen.findByRole('form', { name: 'Farm settings' });
      const save = within(form).getByRole('button', { name: 'Save farm settings' });
      const offline = within(form).getByRole('textbox', {
        name: 'Lost connection without a check, idle printer (seconds)',
      });
      await user.clear(offline);
      await user.type(offline, '7');
      await user.click(save);
      await waitFor(() => expect(farmPuts(fetch)).toHaveLength(1));
      // The answer brought the other tabs' new values; this form's copy of them is now old.
      await within(form).findByRole('status');
      await user.clear(offline);
      await user.type(offline, '8');
      await user.click(save);
      await waitFor(() => expect(farmPuts(fetch)).toHaveLength(2));
      expect(farmPuts(fetch)[1]?.body).toEqual({ linkLossIdleS: 8 });
    }, 15_000);

    it('saves how long a printer may lose its connection without a check', async () => {
      const fetch = serve();
      renderAt('/settings', fetch);
      const user = userEvent.setup();
      const form = await screen.findByRole('form', { name: 'Farm settings' });
      const idle = within(form).getByRole('textbox', {
        name: 'Lost connection without a check, idle printer (seconds)',
      });
      const printing = within(form).getByRole('textbox', {
        name: 'Lost connection without a check, printing printer (minutes)',
      });
      expect(idle).toHaveValue('60');
      expect(printing).toHaveValue('10');
      await user.clear(idle);
      await user.type(idle, '180');
      await user.clear(printing);
      await user.type(printing, '30');
      await user.click(within(form).getByRole('button', { name: 'Save farm settings' }));
      await waitFor(() => expect(farmPuts(fetch)).toHaveLength(1));
      expect(farmPuts(fetch)[0]?.body).toEqual({ linkLossIdleS: 180, linkLossPrintingMin: 30 });
    }, 15_000);

    it('saves the start cost in its own section of the Power tab', async () => {
      const fetch = serve();
      renderAt('/settings?tab=power', fetch);
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: 'Start cost' }));
      const form = await screen.findByRole('form', { name: 'Power settings' });
      const cost = within(form).getByRole('textbox', { name: 'Start cost' });
      expect(cost).toHaveAccessibleDescription(/a big printer may take 2/);
      await user.clear(cost);
      await user.type(cost, '2');
      await user.click(within(form).getByRole('button', { name: 'Save' }));
      await waitFor(() =>
        expect(farmPuts(fetch)).toEqual([
          { method: 'PUT', path: '/api/settings/farm', body: { startCost: 2 } },
        ]),
      );
    }, 15_000);

    it('keeps an unsaved start cost while the power sources are shown', async () => {
      renderAt('/settings?tab=power', serve());
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: 'Start cost' }));
      const cost = await screen.findByRole('textbox', { name: 'Start cost' });
      await user.clear(cost);
      await user.type(cost, '2');
      await user.click(screen.getByRole('button', { name: 'Power sources' }));
      expect(screen.queryByRole('textbox', { name: 'Start cost' })).toBeNull();
      await user.click(screen.getByRole('button', { name: 'Start cost' }));
      expect(await screen.findByRole('textbox', { name: 'Start cost' })).toHaveValue('2');
    }, 15_000);

    it('opens the Power tab on its power sources', async () => {
      renderAt('/settings?tab=power', serve());
      expect(await screen.findByRole('button', { name: 'Power sources' })).toHaveAttribute(
        'aria-current',
        'page',
      );
      expect(screen.queryByRole('textbox', { name: 'Start cost' })).toBeNull();
    });
  });

  it('the General form leaves storage and backups to the Files tab', async () => {
    renderAt('/settings', serve());
    const form = await screen.findByRole('form', { name: 'Farm settings' });
    expect(within(form).queryByRole('group', { name: 'Storage' })).toBeNull();
    expect(
      within(form).queryByRole('textbox', { name: 'Configuration backup interval (hours)' }),
    ).toBeNull();
  });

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
      name: 'Lost connection without a check, idle printer (seconds)',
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
    ).toEqual(['/farm/edit', '/condition', '/printer-models', '/access', '/settings']);
    const sections = screen.getAllByRole('navigation', { name: 'Sections' });
    const bottom = sections.at(-1) as HTMLElement;
    expect(within(bottom).getByRole('link', { name: 'More' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('switches print blocks off under Features', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderAt('/settings', fetch);
    const features = await screen.findByRole('form', { name: 'Features' });
    const blocks = within(features).getByRole('switch', { name: 'Print blocks' });
    expect(blocks).toBeChecked();
    await user.click(blocks);
    await user.click(within(features).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { printBlocksFeature: 'off' },
      }),
    );
  });

  it('turns AI clients on under Features, and says what they read', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderAt('/settings', fetch);
    const features = await screen.findByRole('form', { name: 'Features' });
    const clients = within(features).getByRole('switch', { name: 'AI clients' });
    expect(clients).not.toBeChecked();
    expect(clients).toHaveAccessibleDescription(
      /printers, queues and prints, orders and customers, people, spools and catalog/,
    );
    await user.click(clients);
    await user.click(within(features).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { aiClientsFeature: 'on' },
      }),
    );
  });
});
