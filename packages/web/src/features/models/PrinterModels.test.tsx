import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import type { PrinterModel, PrinterProfile } from '../../app/api.ts';
import { activateLocale } from '../../i18n/i18n.ts';
import {
  type BedKey,
  bedLevels,
  fakeFetch,
  klipperLevels,
  lightLevels,
  maintenanceLevels,
  me,
  printerModel,
  printerProfile,
  rectangle,
  serviceLevels,
  TEST_NOW,
  timingLevels,
  visitResponse,
} from '../../test/fixtures.ts';

const clock = new FakeClock(TEST_NOW);

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const manager = me({
  roles: ['admin'],
  permissions: ['printers.manage', 'printers.view', 'settings.manage'],
});

/** Profile deletes the fake server took, with the profile their printers moved to. */
let deletes: Array<{ path: string; replacement: string }> = [];

/** A fake server with models and profiles that change as the requests say. */
function serve(
  start: {
    models?: PrinterModel[];
    profiles?: PrinterProfile[];
    /** The bed level values the farm sets. */
    farm?: Partial<Record<BedKey, unknown>>;
    /** The bed level values the model sets. */
    modelBed?: Partial<Record<BedKey, unknown>>;
    /** What the signed-in manager may do; the model manager's permissions by default. */
    permissions?: string[];
  } = {},
) {
  let models = start.models ?? [printerModel()];
  let profiles = start.profiles ?? [printerProfile()];
  const own: Record<string, unknown> = {
    coolingMin: 20,
    offlineNotifyMin: null,
    leftOnWarnMin: null,
    pausedHotNozzle: null,
    visitNozzleHeat: null,
  };
  const level = (key: string, farm: number | string) => ({
    value: own[key] ?? farm,
    from: own[key] === null ? 'farm' : 'model',
    farm,
    model: own[key],
  });
  /** What the profile sets itself; the model's cooling time is the one `own` holds. */
  const ownProfile: Record<string, unknown> = {
    coolingMin: null,
    offlineNotifyMin: null,
    leftOnWarnMin: null,
    pausedHotNozzle: null,
    visitNozzleHeat: null,
  };
  const profileLevel = (key: string, farm: number | string) => {
    const inherited = own[key] ?? farm;
    return {
      value: ownProfile[key] ?? inherited,
      from: ownProfile[key] !== null ? 'profile' : own[key] === null ? 'farm' : 'model',
      farm,
      model: own[key],
      profile: ownProfile[key],
    };
  };
  return fakeFetch((method, path, body, query) => {
    if (path.startsWith('/api/printer-profiles/') && path.endsWith('/settings')) {
      if (method === 'PUT') Object.assign(ownProfile, body);
      return {
        status: 200,
        body: {
          ...bedLevels(
            { farm: start.farm ?? {}, model: { ...start.modelBed, ...own }, profile: ownProfile },
            'profile',
          ),
          ...lightLevels({}, 'profile'),
          ...timingLevels({}, 'profile'),
          ...serviceLevels({}, 'profile'),
          ...maintenanceLevels({}, 'profile'),
          ...klipperLevels({}, 'profile'),
          coolingMin: profileLevel('coolingMin', 0),
          offlineNotifyMin: profileLevel('offlineNotifyMin', 5),
          leftOnWarnMin: profileLevel('leftOnWarnMin', 60),
          pausedHotNozzle: profileLevel('pausedHotNozzle', 'warn'),
          visitNozzleHeat: profileLevel('visitNozzleHeat', 'off'),
        },
      };
    }
    if (path.startsWith('/api/printer-profiles/') && method === 'PATCH') {
      return { status: 200, body: profiles[0] };
    }
    if (path.startsWith('/api/printer-models/') && path.endsWith('/settings')) {
      if (method === 'PUT') Object.assign(own, body);
      return {
        status: 200,
        body: {
          ...bedLevels({ farm: start.farm ?? {}, model: { ...start.modelBed, ...own } }),
          ...lightLevels(),
          ...timingLevels(),
          ...serviceLevels(),
          ...maintenanceLevels({}),
          ...klipperLevels({}),
          coolingMin: level('coolingMin', 0),
          offlineNotifyMin: level('offlineNotifyMin', 5),
          leftOnWarnMin: level('leftOnWarnMin', 60),
          pausedHotNozzle: level('pausedHotNozzle', 'warn'),
          visitNozzleHeat: level('visitNozzleHeat', 'off'),
        },
      };
    }
    if (path.startsWith('/api/printer-models/') && method === 'PATCH') {
      return { status: 200, body: models[0] };
    }
    if (path === '/api/auth/me') {
      return {
        status: 200,
        body:
          start.permissions === undefined
            ? manager
            : { ...manager, permissions: start.permissions },
      };
    }
    if (path.endsWith('/light-descriptors')) return { status: 200, body: [] };
    if (path.endsWith('/light-candidates')) {
      return {
        status: 200,
        body: { pins: [], leds: [], macros: [], devices: null, strips: null },
      };
    }
    if (path === '/api/printers') return { status: 200, body: [] };
    if (path === '/api/visit') return { status: 200, body: visitResponse() };
    if (path === '/api/places') return { status: 200, body: [] };
    if (path === '/api/printer-models' && method === 'GET') return { status: 200, body: models };
    if (path === '/api/printer-profiles' && method === 'GET') {
      return { status: 200, body: profiles };
    }
    if (path === '/api/printer-models' && method === 'POST') {
      const input = body as { vendor: string; name: string; bed: { maxHeight: number } };
      const created = printerModel({
        id: '00000000-0000-4000-8000-0000000000d2',
        vendor: input.vendor,
        name: input.name,
        bed: rectangle(300, 300, input.bed.maxHeight),
      });
      models = [...models, created];
      return { status: 201, body: created };
    }
    if (path === '/api/printer-profiles' && method === 'POST') {
      const created = printerProfile({
        id: '00000000-0000-4000-8000-0000000000e2',
        ...(body as object),
      });
      profiles = [...profiles, created];
      return { status: 201, body: created };
    }
    if (method === 'DELETE' && path.startsWith('/api/printer-profiles/')) {
      const replacement = query.get('replacementProfileId');
      if (replacement !== null) {
        deletes.push({ path, replacement });
        return { status: 204 };
      }
      return {
        status: 409,
        body: { error: 'Printers use this profile: Luna', code: 'profile_in_use' },
      };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

function renderAt(fetch: typeof globalThis.fetch, path = '/printer-models') {
  const history = createMemoryHistory({ initialEntries: [path] });
  render(<App fetch={fetch} clock={clock} history={history} />);
  return history;
}

/** Opens a tab of a dialog and returns its panel, the only one shown. */
async function openTab(
  user: ReturnType<typeof userEvent.setup>,
  dialog: HTMLElement,
  name: string,
) {
  await user.click(within(dialog).getByRole('tab', { name }));
  return within(dialog).getByRole('tabpanel', { name });
}

/** Which tab panels the form holds, by tab, and whether each is inert. */
function panels(dialog: HTMLElement) {
  return [...dialog.querySelectorAll('[data-edit-tab]')].map((panel) => [
    panel.getAttribute('data-edit-tab'),
    panel.hasAttribute('data-inert'),
  ]);
}

describe('the printer models page', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await activateLocale('en');
  });

  it('lists models with their bed and profiles, and leads to the Orca import', async () => {
    const fetch = serve({
      models: [
        printerModel({
          printerCount: 2,
          source: {
            id: 'orca',
            key: 'Whiskers Works/Whiskers Works Mittens 220',
            ref: {
              sourceName: 'OrcaSlicer',
              release: 'v9.9.9',
              license: 'AGPL-3.0',
              url: 'https://example.com/orca/mittens.json',
            },
          },
        }),
      ],
      profiles: [
        printerProfile({ printerCount: 2 }),
        printerProfile({
          id: '00000000-0000-4000-8000-0000000000e3',
          name: 'Whiskers Works Mittens 220 0.8 nozzle',
          variant: '0.8',
          nozzleDiameters: [0.8],
          bed: rectangle(220, 215, 240),
        }),
      ],
    });
    renderAt(fetch);
    const card = (
      await screen.findByRole('heading', { name: 'Whiskers Works Mittens 220' })
    ).closest('li') as HTMLElement;
    expect(card).toHaveTextContent('Whiskers Works · 220 × 215 mm · up to 250 mm high');
    expect(card).toHaveTextContent('Used by 2 printers');
    expect(
      within(card).getByRole('link', { name: 'From OrcaSlicer v9.9.9 (AGPL-3.0)' }),
    ).toHaveAttribute('href', 'https://example.com/orca/mittens.json');
    expect(card).toHaveTextContent('Own bed: 220 × 215 mm, up to 240 mm high');
    expect(
      screen.getByRole('link', { name: 'Update the printer database from Orca Slicer' }),
    ).toHaveAttribute('href', '/printer-models/import');
  });

  it('adds a model by hand and a profile to it', async () => {
    const fetch = serve({ models: [], profiles: [] });
    renderAt(fetch);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Add model' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a printer model' });
    await user.type(within(dialog).getByLabelText('Vendor'), 'Purrfect Prints');
    await user.type(within(dialog).getByLabelText('Model'), 'Biscuit');
    await user.click(within(dialog).getByRole('radio', { name: 'Round' }));
    // The farm keeps the height for reference and checks no plate against it.
    expect(within(dialog).getByRole('textbox', { name: 'Height, mm' })).toHaveAccessibleDescription(
      'For reference: the farm does not check how tall a plate is yet.',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Add model' }));
    await waitFor(() =>
      expect(fetch.calls.find((call) => call.method === 'POST')?.body).toMatchObject({
        vendor: 'Purrfect Prints',
        name: 'Biscuit',
        technology: 'fff',
        variants: ['0.4'],
        bed: { maxHeight: 250, exclude: [] },
      }),
    );
    const sent = fetch.calls.find((call) => call.method === 'POST')?.body as {
      bed: { polygon: number[][] };
    };
    expect(sent.bed.polygon).toHaveLength(72);

    const card = (await screen.findByRole('heading', { name: 'Biscuit' })).closest(
      'li',
    ) as HTMLElement;
    await user.click(within(card).getByRole('button', { name: 'Add profile' }));
    const profileDialog = await screen.findByRole('dialog', { name: 'Add a profile to Biscuit' });
    expect(within(profileDialog).getByLabelText('Name')).toHaveValue('Biscuit 0.4');
    expect(
      within(
        within(profileDialog).getByRole('radiogroup', { name: 'Nozzle diameter, mm' }),
      ).getByRole('radio', { name: '0.4' }),
    ).toBeChecked();
    await user.click(within(profileDialog).getByRole('button', { name: 'Add profile' }));
    await waitFor(() =>
      expect(fetch.calls.filter((call) => call.method === 'POST').at(-1)).toEqual({
        method: 'POST',
        path: '/api/printer-profiles',
        body: {
          modelId: '00000000-0000-4000-8000-0000000000d2',
          name: 'Biscuit 0.4',
          variant: '0.4',
          nozzleDiameters: [0.4],
          nozzleType: null,
          gcodeFlavor: null,
          mode: 'single',
        },
      }),
    );
  });

  it('adds a copy-mode profile and lists the modes of each nozzle on the model', async () => {
    const fetch = serve();
    renderAt(fetch);
    const user = userEvent.setup();
    const card = (
      await screen.findByRole('heading', { name: 'Whiskers Works Mittens 220' })
    ).closest('li') as HTMLElement;
    await user.click(within(card).getByRole('button', { name: 'Add profile' }));
    const dialog = await screen.findByRole('dialog', { name: /Add a profile to/ });
    await user.click(
      within(within(dialog).getByRole('radiogroup', { name: 'Mode' })).getByRole('radio', {
        name: 'Copy',
      }),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Add profile' }));
    await waitFor(() =>
      expect(fetch.calls.filter((call) => call.method === 'POST').at(-1)?.body).toMatchObject({
        mode: 'copy',
      }),
    );
    expect(await within(card).findByText('0.4 nozzle: Single, Copy')).toBeInTheDocument();
  });

  it('changes a model’s own settings, with the farm value as what an empty field uses', async () => {
    const fetch = serve();
    renderAt(fetch);
    const user = userEvent.setup();
    const card = (
      await screen.findByRole('heading', { name: 'Whiskers Works Mittens 220' })
    ).closest('li') as HTMLElement;
    await user.click(
      within(card).getAllByRole('button', {
        name: 'Change Whiskers Works Mittens 220',
      })[0] as HTMLElement,
    );
    const dialog = await screen.findByRole('dialog', { name: 'Change Whiskers Works Mittens 220' });
    const own = within(within(dialog).getByRole('tabpanel', { name: 'Model' })).getByRole('group', {
      name: 'Own settings',
    });
    const cooling = within(own).getByLabelText('Cooling before clearing (minutes)');
    expect(cooling).toHaveValue('20');
    const offline = within(own).getByLabelText('Report a lost connection after (minutes)');
    expect(offline).toHaveValue('');
    expect(offline).toHaveAttribute('placeholder', '5');
    expect(offline).toHaveAccessibleDescription(/Empty uses the farm value: 5 minutes\./);
    expect(within(own).getByLabelText('Report a printer left on after (minutes)')).toHaveAttribute(
      'placeholder',
      '60',
    );

    await user.clear(cooling);
    await user.type(offline, '2');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/printer-models/00000000-0000-4000-8000-0000000000d1/settings',
        body: { coolingMin: null, offlineNotifyMin: 2 },
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  /** Opens the dialog of the first model, as someone who changes models. */
  async function openModelDialog(fetch: typeof globalThis.fetch) {
    renderAt(fetch);
    const user = userEvent.setup();
    const card = (
      await screen.findByRole('heading', { name: 'Whiskers Works Mittens 220' })
    ).closest('li') as HTMLElement;
    await user.click(
      within(card).getAllByRole('button', {
        name: 'Change Whiskers Works Mittens 220',
      })[0] as HTMLElement,
    );
    const dialog = await screen.findByRole('dialog', { name: 'Change Whiskers Works Mittens 220' });
    return { user, dialog };
  }

  it('shows the light settings of a model, but its lights only with lights.manage', async () => {
    const { user, dialog } = await openModelDialog(serve());
    const lights = await openTab(user, dialog, 'Lights');
    const settings = within(lights).getByRole('group', { name: 'Light settings' });
    expect(
      within(settings).getByRole('radiogroup', { name: 'Auto light' }),
    ).toHaveAccessibleDescription('Follows the farm: off');
    expect(within(dialog).queryByRole('heading', { name: 'Lights' })).toBeNull();
  });

  it('sets the light settings of a model and describes its lights', async () => {
    const fetch = serve({ permissions: [...manager.permissions, 'lights.manage'] });
    const { user, dialog } = await openModelDialog(fetch);
    const lights = await openTab(user, dialog, 'Lights');
    expect(await within(lights).findByRole('heading', { name: 'Lights' })).toBeInTheDocument();
    expect(await within(lights).findByRole('button', { name: 'Add a light' })).toBeInTheDocument();
    await user.click(within(lights).getByRole('radio', { name: /Enforced by the manager/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/printer-models/00000000-0000-4000-8000-0000000000d1/settings',
        body: { lightControl: 'enforced' },
      }),
    );
  });

  it('sets the bed level check for a model, with the farm value as what it follows', async () => {
    const fetch = serve({ farm: { bedCheck: 'on', bedQuickLimitMm: 0.8, bedForceDays: 14 } });
    renderAt(fetch);
    const user = userEvent.setup();
    const card = (
      await screen.findByRole('heading', { name: 'Whiskers Works Mittens 220' })
    ).closest('li') as HTMLElement;
    await user.click(
      within(card).getAllByRole('button', {
        name: 'Change Whiskers Works Mittens 220',
      })[0] as HTMLElement,
    );
    const dialog = await screen.findByRole('dialog', { name: 'Change Whiskers Works Mittens 220' });
    const maintenance = await openTab(user, dialog, 'Maintenance');
    const bed = within(maintenance).getByRole('group', { name: 'Bed level' });
    const check = within(bed).getByRole('radiogroup', { name: 'Bed level check' });
    expect(within(check).getByRole('radio', { name: 'Inherit' })).toBeChecked();
    expect(check).toHaveAccessibleDescription('Follows the farm: on');
    expect(within(bed).getByLabelText('Quick limit (mm)')).toHaveAttribute('placeholder', '0.8');
    const forced = within(bed).getByRole('radiogroup', { name: 'Forced measurement' });
    expect(forced).toHaveAccessibleDescription('Follows the farm: every 14 days');

    await user.click(within(check).getByRole('radio', { name: 'Off' }));
    expect(check).toHaveAccessibleDescription('The farm’s value: on');
    expect(within(bed).queryByLabelText('Quick limit (mm)')).toBeNull();
    await user.click(within(check).getByRole('radio', { name: 'Inherit' }));
    await user.type(within(bed).getByLabelText('Controlled limit L (mm)'), '0.35');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/printer-models/00000000-0000-4000-8000-0000000000d1/settings',
        body: { bedLimitMm: 0.35 },
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('keeps a model with an invalid measurement command open and unsaved', async () => {
    const fetch = serve({ farm: { bedCheck: 'on' } });
    renderAt(fetch);
    const user = userEvent.setup();
    const card = (
      await screen.findByRole('heading', { name: 'Whiskers Works Mittens 220' })
    ).closest('li') as HTMLElement;
    await user.click(
      within(card).getAllByRole('button', {
        name: 'Change Whiskers Works Mittens 220',
      })[0] as HTMLElement,
    );
    const dialog = await screen.findByRole('dialog', { name: 'Change Whiskers Works Mittens 220' });
    const maintenance = await openTab(user, dialog, 'Maintenance');
    const command = within(maintenance).getByLabelText('Measurement command');
    await user.click(command);
    await user.paste('SAVE_CONFIG');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(command).toHaveFocus();
    expect(fetch.calls.filter((call) => call.method === 'PUT')).toEqual([]);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('asks before closing a model with an own setting not saved', async () => {
    renderAt(serve());
    const user = userEvent.setup();
    const card = (
      await screen.findByRole('heading', { name: 'Whiskers Works Mittens 220' })
    ).closest('li') as HTMLElement;
    await user.click(
      within(card).getAllByRole('button', {
        name: 'Change Whiskers Works Mittens 220',
      })[0] as HTMLElement,
    );
    const dialog = await screen.findByRole('dialog', { name: 'Change Whiskers Works Mittens 220' });
    await user.type(within(dialog).getByLabelText('Report a lost connection after (minutes)'), '3');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(
      await screen.findByRole('dialog', { name: 'You have unsaved changes' }),
    ).toBeInTheDocument();
  });

  it('splits an existing model over five tabs and opens on the first', async () => {
    const { dialog } = await openModelDialog(serve());
    expect(dialog.parentElement).toHaveClass('max-w-[60rem]');
    const tabs = within(
      within(dialog).getByRole('tablist', { name: 'Change Whiskers Works Mittens 220' }),
    ).getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      'Model',
      'Maintenance',
      'Quirks',
      'Service files',
      'Lights',
    ]);
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
    const main = within(dialog).getByRole('tabpanel', { name: 'Model' });
    expect(within(main).getByLabelText('Vendor')).toHaveValue('Whiskers Works');
    expect(within(main).getByRole('group', { name: 'Own settings' })).toBeInTheDocument();
    expect(within(main).queryByRole('group', { name: 'Bed level' })).toBeNull();
  });

  it('shows the bed level check, the service files and the light settings on their own tabs', async () => {
    const { user, dialog } = await openModelDialog(
      serve({ permissions: [...manager.permissions, 'lights.manage'] }),
    );
    const maintenance = await openTab(user, dialog, 'Maintenance');
    expect(within(maintenance).getByRole('group', { name: 'Bed level' })).toBeInTheDocument();
    expect(within(maintenance).queryByLabelText('Vendor')).toBeNull();
    const service = await openTab(user, dialog, 'Service files');
    expect(within(service).getByLabelText('Thumbnail sizes and formats')).toBeInTheDocument();
    expect(
      within(service).getByRole('button', { name: /Stop a repeat when the spool may run short$/ }),
    ).toBeInTheDocument();
    const lights = await openTab(user, dialog, 'Lights');
    expect(within(lights).getByRole('group', { name: 'Light settings' })).toBeInTheDocument();
    expect(await within(lights).findByRole('heading', { name: 'Lights' })).toBeInTheDocument();
    // Every panel stays in the form, so one Save sends them all; the ones not shown are inert.
    expect(panels(dialog)).toEqual([
      ['main', true],
      ['maintenance', true],
      ['quirks', true],
      ['service', true],
      ['lights', false],
    ]);
  });

  it('saves the fields of every tab with one Save', async () => {
    const fetch = serve();
    const { user, dialog } = await openModelDialog(fetch);
    await user.clear(within(dialog).getByLabelText('Cooling before clearing (minutes)'));
    const maintenance = await openTab(user, dialog, 'Maintenance');
    const check = within(maintenance).getByRole('radiogroup', { name: 'Bed level check' });
    await user.click(within(check).getByRole('radio', { name: 'On' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(fetch.calls.filter((call) => call.method === 'PATCH')).toHaveLength(1);
    expect(fetch.calls.filter((call) => call.method === 'PUT')).toEqual([
      {
        method: 'PUT',
        path: '/api/printer-models/00000000-0000-4000-8000-0000000000d1/settings',
        body: { coolingMin: null, bedCheck: 'on' },
      },
    ]);
  });

  it('opens the tab of an invalid field when Save is pressed elsewhere', async () => {
    const fetch = serve({ farm: { bedCheck: 'on' } });
    const { user, dialog } = await openModelDialog(fetch);
    const maintenance = await openTab(user, dialog, 'Maintenance');
    const command = within(maintenance).getByLabelText('Measurement command');
    await user.click(command);
    await user.paste('SAVE_CONFIG');
    await openTab(user, dialog, 'Model');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(command).toHaveFocus());
    expect(within(dialog).getByRole('tab', { name: 'Maintenance' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(command).toHaveAccessibleDescription(
      /Line 1: the farm never sends this command during a measurement\./,
    );
    expect(fetch.calls.filter((call) => call.method !== 'GET')).toEqual([]);
    expect(screen.getByRole('dialog', { name: 'Change Whiskers Works Mittens 220' })).toBeVisible();
  });

  it('opens the service files tab when its sizes are refused on another tab', async () => {
    const fetch = serve();
    const { user, dialog } = await openModelDialog(fetch);
    const service = await openTab(user, dialog, 'Service files');
    await user.type(within(service).getByLabelText('Thumbnail sizes and formats'), 'mouse');
    await openTab(user, dialog, 'Lights');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(within(dialog).getByRole('tab', { name: 'Service files' })).toHaveAttribute(
        'aria-selected',
        'true',
      ),
    );
    expect(
      within(within(dialog).getByRole('tabpanel', { name: 'Service files' })).getByText(
        /Write sizes as 32x32\/PNG/,
      ),
    ).toBeInTheDocument();
    expect(fetch.calls.filter((call) => call.method !== 'GET')).toEqual([]);
  });

  it('keeps the add dialog narrow and without tabs', async () => {
    renderAt(serve({ models: [], profiles: [] }));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Add model' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a printer model' });
    expect(dialog.parentElement).toHaveClass('max-w-[30rem]');
    expect(within(dialog).queryByRole('tablist')).toBeNull();
  });

  describe('a profile’s own settings', () => {
    const PROFILE_ID = '00000000-0000-4000-8000-0000000000e1';
    const PROFILE = 'Whiskers Works Mittens 220 0.4 nozzle';

    async function openProfile(fetch: typeof globalThis.fetch) {
      renderAt(fetch);
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: `Change ${PROFILE}` }));
      const dialog = await screen.findByRole('dialog', { name: `Change ${PROFILE}` });
      return { user, dialog };
    }

    it('changes them, with the model’s value as what an empty field uses', async () => {
      const fetch = serve();
      const { user, dialog } = await openProfile(fetch);
      await within(dialog).findByRole('tablist');
      const own = within(within(dialog).getByRole('tabpanel', { name: 'Profile' })).getByRole(
        'group',
        { name: 'Own settings' },
      );
      const cooling = within(own).getByLabelText('Cooling before clearing (minutes)');
      expect(cooling).toHaveValue('');
      expect(cooling).toHaveAttribute('placeholder', '20');
      expect(cooling).toHaveAccessibleDescription(/Empty uses the model’s value: 20 minutes\./);
      const offline = within(own).getByLabelText('Report a lost connection after (minutes)');
      expect(offline).toHaveAttribute('placeholder', '5');
      expect(offline).toHaveAccessibleDescription(/Empty uses the farm value: 5 minutes\./);

      await user.type(cooling, '45');
      await user.click(within(dialog).getByRole('button', { name: 'Save' }));
      await waitFor(() =>
        expect(fetch.calls).toContainEqual({
          method: 'PUT',
          path: `/api/printer-profiles/${PROFILE_ID}/settings`,
          body: { coolingMin: 45 },
        }),
      );
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('sets the bed level check, with the model’s value as what it follows', async () => {
      const fetch = serve({
        farm: { bedCheck: 'on' },
        modelBed: { bedLimitMm: 0.3 },
      });
      const { user, dialog } = await openProfile(fetch);
      await within(dialog).findByRole('tablist');
      const maintenance = await openTab(user, dialog, 'Maintenance');
      const bed = within(maintenance).getByRole('group', { name: 'Bed level' });
      const check = within(bed).getByRole('radiogroup', { name: 'Bed level check' });
      expect(check).toHaveAccessibleDescription('Follows the farm: on');
      const limit = within(bed).getByLabelText('Controlled limit L (mm)');
      expect(limit).toHaveAttribute('placeholder', '0.3');
      expect(limit).toHaveAccessibleDescription(/Empty uses the model’s value: 0\.30 mm\./);
      // The profile is the level being edited.
      const where = within(bed).getAllByRole('button', { name: 'Where this setting can be set' });
      expect(where[0]?.querySelector('[data-editing]')?.getAttribute('data-level')).toBe('profile');

      await user.type(limit, '0.25');
      await user.click(within(dialog).getByRole('button', { name: 'Save' }));
      await waitFor(() =>
        expect(fetch.calls).toContainEqual({
          method: 'PUT',
          path: `/api/printer-profiles/${PROFILE_ID}/settings`,
          body: { bedLimitMm: 0.25 },
        }),
      );
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('clears one with an empty field', async () => {
      const fetch = serve();
      const { user, dialog } = await openProfile(fetch);
      const cooling = await within(dialog).findByLabelText('Cooling before clearing (minutes)');
      await user.type(cooling, '45');
      await user.click(within(dialog).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await user.click(await screen.findByRole('button', { name: `Change ${PROFILE}` }));
      const again = await screen.findByLabelText('Cooling before clearing (minutes)');
      await waitFor(() => expect(again).toHaveValue('45'));
      await user.clear(again);
      await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }));
      await waitFor(() =>
        expect(fetch.calls.filter((call) => call.method === 'PUT').at(-1)).toEqual({
          method: 'PUT',
          path: `/api/printer-profiles/${PROFILE_ID}/settings`,
          body: { coolingMin: null },
        }),
      );
    });

    it('leaves the settings alone when only the name changed', async () => {
      const fetch = serve();
      const { user, dialog } = await openProfile(fetch);
      const name = await within(dialog).findByLabelText('Name');
      await user.type(name, ' B');
      await user.click(within(dialog).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(fetch.calls.some((call) => call.method === 'PUT')).toBe(false);
    });

    it('asks before closing with an own setting not saved', async () => {
      const { user, dialog } = await openProfile(serve());
      await user.type(
        await within(dialog).findByLabelText('Report a lost connection after (minutes)'),
        '3',
      );
      await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      expect(
        await screen.findByRole('dialog', { name: 'You have unsaved changes' }),
      ).toBeInTheDocument();
    });

    it('is not offered while the profile is being added, as it has no printers yet', async () => {
      renderAt(serve({ profiles: [] }));
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: 'Add profile' }));
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).queryByRole('group', { name: 'Own settings' })).toBeNull();
      expect(within(dialog).queryByRole('group', { name: 'Bed level' })).toBeNull();
      expect(within(dialog).queryByRole('tablist')).toBeNull();
      expect(dialog.parentElement).toHaveClass('max-w-[30rem]');
    });

    it('splits an existing profile over five tabs and opens on the first', async () => {
      const { dialog } = await openProfile(serve());
      await within(dialog).findByRole('tablist');
      expect(dialog.parentElement).toHaveClass('max-w-[60rem]');
      const tabs = within(
        within(dialog).getByRole('tablist', { name: `Change ${PROFILE}` }),
      ).getAllByRole('tab');
      expect(tabs.map((tab) => tab.textContent)).toEqual([
        'Profile',
        'Maintenance',
        'Quirks',
        'Service files',
        'Lights',
      ]);
      expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
      const main = within(dialog).getByRole('tabpanel', { name: 'Profile' });
      expect(within(main).getByLabelText('Name')).toHaveValue(PROFILE);
      expect(within(main).getByRole('group', { name: 'Own settings' })).toBeInTheDocument();
      expect(within(main).queryByRole('group', { name: 'Bed level' })).toBeNull();
    });

    it('shows the bed level check, the service files and the light settings on their own tabs', async () => {
      const { user, dialog } = await openProfile(
        serve({ permissions: [...manager.permissions, 'lights.manage'] }),
      );
      await within(dialog).findByRole('tablist');
      const maintenance = await openTab(user, dialog, 'Maintenance');
      expect(within(maintenance).getByRole('group', { name: 'Bed level' })).toBeInTheDocument();
      const service = await openTab(user, dialog, 'Service files');
      expect(within(service).getByLabelText('Thumbnail sizes and formats')).toBeInTheDocument();
      expect(
        within(service).getByRole('button', {
          name: /Stop a repeat when the spool may run short$/,
        }),
      ).toBeInTheDocument();
      const lights = await openTab(user, dialog, 'Lights');
      expect(within(lights).getByRole('group', { name: 'Light settings' })).toBeInTheDocument();
      expect(await within(lights).findByRole('heading', { name: 'Lights' })).toBeInTheDocument();
      expect(panels(dialog)).toEqual([
        ['main', true],
        ['maintenance', true],
        ['quirks', true],
        ['service', true],
        ['lights', false],
      ]);
    });

    it('saves the fields of every tab with one Save', async () => {
      const fetch = serve();
      const { user, dialog } = await openProfile(fetch);
      await user.type(
        await within(dialog).findByLabelText('Cooling before clearing (minutes)'),
        '45',
      );
      const maintenance = await openTab(user, dialog, 'Maintenance');
      const check = within(maintenance).getByRole('radiogroup', { name: 'Bed level check' });
      await user.click(within(check).getByRole('radio', { name: 'On' }));
      await user.click(within(dialog).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(fetch.calls.filter((call) => call.method === 'PATCH')).toHaveLength(1);
      expect(fetch.calls.filter((call) => call.method === 'PUT')).toEqual([
        {
          method: 'PUT',
          path: `/api/printer-profiles/${PROFILE_ID}/settings`,
          body: { coolingMin: 45, bedCheck: 'on' },
        },
      ]);
    });

    it('opens the tab of an invalid field when Save is pressed elsewhere', async () => {
      const fetch = serve({ farm: { bedCheck: 'on' } });
      const { user, dialog } = await openProfile(fetch);
      await within(dialog).findByRole('tablist');
      const maintenance = await openTab(user, dialog, 'Maintenance');
      const command = within(maintenance).getByLabelText('Measurement command');
      await user.click(command);
      await user.paste('SAVE_CONFIG');
      await openTab(user, dialog, 'Lights');
      await user.click(within(dialog).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(command).toHaveFocus());
      expect(within(dialog).getByRole('tab', { name: 'Maintenance' })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      expect(command).toHaveAccessibleDescription(
        /Line 1: the farm never sends this command during a measurement\./,
      );
      expect(fetch.calls.filter((call) => call.method !== 'GET')).toEqual([]);
      expect(screen.getByRole('dialog', { name: `Change ${PROFILE}` })).toBeVisible();
    });
  });

  it('names a new profile after the model and its nozzle until the name is typed', async () => {
    renderAt(serve({ profiles: [] }));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Add profile' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'Add a profile to Whiskers Works Mittens 220',
    });
    const name = within(dialog).getByLabelText('Name');
    expect(name).toHaveValue('Whiskers Works Mittens 220 0.4');

    const variant = within(dialog).getByRole('radiogroup', { name: 'Nozzle variant' });
    const diameter = within(dialog).getByRole('radiogroup', { name: 'Nozzle diameter, mm' });
    await user.click(within(variant).getByRole('radio', { name: '0.6' }));
    expect(name).toHaveValue('Whiskers Works Mittens 220 0.6');
    // Without a variant the diameter names the nozzle.
    await user.click(within(variant).getByRole('radio', { name: 'None' }));
    await user.click(within(diameter).getByRole('radio', { name: '0.8' }));
    expect(name).toHaveValue('Whiskers Works Mittens 220 0.8');

    await user.clear(name);
    await user.type(name, 'Mittens with the fat nozzle');
    await user.click(within(diameter).getByRole('radio', { name: '0.6' }));
    await user.click(within(variant).getByRole('radio', { name: 'Custom' }));
    await user.type(within(dialog).getByLabelText('Custom nozzle variant'), '0.6HF');
    expect(name).toHaveValue('Mittens with the fat nozzle');
  });

  it('keeps a profile name that was not made from its nozzle', async () => {
    renderAt(serve());
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', { name: 'Change Whiskers Works Mittens 220 0.4 nozzle' }),
    );
    const dialog = await screen.findByRole('dialog');
    const variant = await within(dialog).findByRole('radiogroup', { name: 'Nozzle variant' });
    await user.click(within(variant).getByRole('radio', { name: '0.6' }));
    expect(within(dialog).getByLabelText('Name')).toHaveValue(
      'Whiskers Works Mittens 220 0.4 nozzle',
    );
  });

  it('offers the usual nozzle values with one press, and any other after Custom', async () => {
    const fetch = serve({ profiles: [] });
    renderAt(fetch);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Add profile' }));
    const dialog = await screen.findByRole('dialog');
    const group = (name: string) => within(dialog).getByRole('radiogroup', { name });
    expect(within(group('Nozzle variant')).getByRole('radio', { name: '0.4' })).toBeChecked();
    expect(within(group('Nozzle diameter, mm')).getByRole('radio', { name: '0.4' })).toBeChecked();
    expect(within(group('Nozzle type')).getByRole('radio', { name: 'None' })).toBeChecked();
    expect(within(group('G-code flavour')).getByRole('radio', { name: 'None' })).toBeChecked();
    expect(within(dialog).queryByRole('textbox', { name: /^Custom/ })).toBeNull();

    await user.click(within(group('Nozzle type')).getByRole('radio', { name: 'Hardened steel' }));
    await user.click(within(group('G-code flavour')).getByRole('radio', { name: 'Klipper' }));
    await user.click(within(group('Nozzle diameter, mm')).getByRole('radio', { name: 'Custom' }));
    const diameters = within(dialog).getByRole('textbox', { name: 'Custom nozzle diameter, mm' });
    expect(diameters).toHaveValue('0.4');
    await user.type(diameters, ', 0.6');
    await user.click(within(dialog).getByRole('button', { name: 'Add profile' }));
    await waitFor(() =>
      expect(fetch.calls.find((call) => call.method === 'POST')?.body).toMatchObject({
        variant: '0.4',
        nozzleDiameters: [0.4, 0.6],
        nozzleType: 'hardened_steel',
        gcodeFlavor: 'klipper',
      }),
    );
  });

  it('opens a profile with an unusual value on Custom, showing the value', async () => {
    renderAt(serve({ profiles: [printerProfile({ nozzleType: 'tungsten_carbide' })] }));
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', { name: 'Change Whiskers Works Mittens 220 0.4 nozzle' }),
    );
    const dialog = await screen.findByRole('dialog');
    const type = await within(dialog).findByRole('radiogroup', { name: 'Nozzle type' });
    expect(within(type).getByRole('radio', { name: 'Custom' })).toBeChecked();
    expect(within(dialog).getByRole('textbox', { name: 'Custom nozzle type' })).toHaveValue(
      'tungsten_carbide',
    );
    const flavour = within(dialog).getByRole('radiogroup', { name: 'G-code flavour' });
    expect(within(flavour).getByRole('radio', { name: 'Klipper' })).toBeChecked();
  });

  it('moves the printers of a deleted profile to the replacement picked', async () => {
    deletes = [];
    const inUse = printerProfile({ printerCount: 2 });
    const wide = printerProfile({
      id: '00000000-0000-4000-8000-0000000000e3',
      name: 'Whiskers Works Mittens 220 0.6 nozzle',
      variant: '0.6',
      nozzleDiameters: [0.6],
    });
    const fine = printerProfile({
      id: '00000000-0000-4000-8000-0000000000e4',
      name: 'Whiskers Works Mittens 220 0.2 nozzle',
      variant: '0.2',
      nozzleDiameters: [0.2],
    });
    renderAt(serve({ profiles: [inUse, wide, fine] }));
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', { name: 'Delete Whiskers Works Mittens 220 0.4 nozzle' }),
    );
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('2 printers use this profile.');
    await user.click(within(dialog).getByRole('button', { name: /Move them to/ }));
    await user.click(
      await screen.findByRole('option', { name: 'Whiskers Works Mittens 220 0.2 nozzle' }),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Delete profile' }));
    await waitFor(() =>
      expect(deletes).toEqual([
        { path: `/api/printer-profiles/${inUse.id}`, replacement: fine.id },
      ]),
    );
  });

  it('explains that a profile in use cannot go while the model has no other', async () => {
    renderAt(serve({ profiles: [printerProfile({ printerCount: 1 })] }));
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', { name: 'Delete Whiskers Works Mittens 220 0.4 nozzle' }),
    );
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(
      '1 printer uses this profile, and the model has no other profile for it. Add another profile to the model first.',
    );
    expect(within(dialog).queryByRole('button', { name: 'Delete profile' })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Add profile' }));
    expect(
      await screen.findByRole('dialog', { name: 'Add a profile to Whiskers Works Mittens 220' }),
    ).toBeInTheDocument();
  });

  it('says why the server refused to delete a profile', async () => {
    const fetch = serve();
    renderAt(fetch);
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', { name: 'Delete Whiskers Works Mittens 220 0.4 nozzle' }),
    );
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Delete profile' }));
    expect(
      await within(dialog).findByText(
        'Printers use this profile. Give them another profile first.',
      ),
    ).toBeInTheDocument();
  });

  it('asks where the printers go in Ukrainian', async () => {
    await activateLocale('uk');
    const other = printerProfile({
      id: '00000000-0000-4000-8000-0000000000e3',
      name: 'Mittens 0.6',
    });
    renderAt(serve({ profiles: [printerProfile({ printerCount: 3 }), other] }));
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', { name: 'Видалити Whiskers Works Mittens 220 0.4 nozzle' }),
    );
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(
      '3 принтери використовують цей профіль. Виберіть профіль, на який їх перевести.',
    );
  });

  it('counts printers with Ukrainian plurals', async () => {
    await activateLocale('uk');
    const fetch = serve({ models: [printerModel({ printerCount: 3 })], profiles: [] });
    renderAt(fetch);
    expect(await screen.findByText('Використовують 3 принтери')).toBeInTheDocument();
  });
});
