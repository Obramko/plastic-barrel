import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import type { Me, PrinterProfile, PrinterView } from '../../app/api.ts';
import { activateLocale } from '../../i18n/i18n.ts';
import {
  type BedKey,
  bedLevels,
  cell,
  fakeFetch,
  klipperLevels,
  lightLevels,
  maintenanceLevels,
  me,
  printer,
  printerProfile,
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
  permissions: [
    'notifications.view',
    'printers.archive',
    'printers.manage',
    'printers.operate',
    'printers.view',
  ],
});

const luna = printer({
  id: '00000000-0000-4000-8000-000000000021',
  name: 'Luna',
  place: cell(1, 1),
  tags: ['big-bed'],
  capabilities: ['status', 'heater_power', 'filament_sensor'],
});

/** A fake server holding one printer that changes as the requests say. */
function serve(
  user: Me,
  start: PrinterView = luna,
  options: {
    hasApiKey?: boolean;
    patchStatus?: number;
    /** The bed level values the printer's model sets. */
    model?: Partial<Record<BedKey, unknown>>;
    /** The bed level values the printer's profile sets. */
    profile?: Partial<Record<BedKey, unknown>>;
    /** The cooling time the printer's profile sets. */
    profileCoolingMin?: number;
    /** The bed level values the farm sets. */
    farm?: Partial<Record<BedKey, unknown>>;
    /** The shared lights the archive check says the printer drives. */
    sharedLights?: string[];
    /** The printer that takes over this one's shared folder, as the archive check says. */
    folderHeir?: string;
    /** The farm's other printers. */
    others?: PrinterView[];
    /** What archiving answers instead of the archive entry. */
    archiveAnswer?: { status: number; body: unknown };
    /** The farm's printer profiles. */
    profiles?: PrinterProfile[];
  } = {},
) {
  let current = start;
  const own: Record<string, unknown> = {
    coolingMin: null,
    offlineNotifyMin: null,
    leftOnWarnMin: null,
    pausedHotNozzle: null,
    visitNozzleHeat: null,
    cameraAccess: null,
  };
  const levels = () => ({
    ...bedLevels(
      {
        farm: options.farm ?? {},
        model: options.model ?? {},
        profile: options.profile ?? {},
        printer: own,
      },
      'printer',
    ),
    ...lightLevels({}, 'printer'),
    ...timingLevels({}, 'printer'),
    ...serviceLevels({}, 'printer'),
    ...maintenanceLevels({}, 'printer'),
    ...klipperLevels({}, 'printer'),
    coolingMin: {
      value: own.coolingMin ?? options.profileCoolingMin ?? 30,
      from:
        own.coolingMin !== null
          ? 'printer'
          : options.profileCoolingMin !== undefined
            ? 'profile'
            : 'model',
      farm: 0,
      model: 30,
      profile: options.profileCoolingMin ?? null,
      printer: own.coolingMin,
    },
    offlineNotifyMin: {
      value: own.offlineNotifyMin ?? 5,
      from: own.offlineNotifyMin === null ? 'farm' : 'printer',
      farm: 5,
      model: null,
      profile: null,
      printer: own.offlineNotifyMin,
    },
    leftOnWarnMin: {
      value: own.leftOnWarnMin ?? 60,
      from: own.leftOnWarnMin === null ? 'farm' : 'printer',
      farm: 60,
      model: null,
      profile: null,
      printer: own.leftOnWarnMin,
    },
    pausedHotNozzle: {
      value: own.pausedHotNozzle ?? 'warn',
      from: own.pausedHotNozzle === null ? 'farm' : 'printer',
      farm: 'warn',
      model: null,
      profile: null,
      printer: own.pausedHotNozzle,
    },
    visitNozzleHeat: {
      value: own.visitNozzleHeat ?? 'off',
      from: own.visitNozzleHeat === null ? 'farm' : 'printer',
      farm: 'off',
      model: null,
      profile: null,
      printer: own.visitNozzleHeat,
    },
    // The printer's location shows its cameras straight from the printers.
    cameraAccess: {
      value: own.cameraAccess ?? 'direct',
      from: own.cameraAccess === null ? 'location' : 'printer',
      farm: 'server',
      location: 'direct',
      model: null,
      profile: null,
      printer: own.cameraAccess,
    },
  });
  return fakeFetch((method, path, body) => {
    if (path === `/api/printers/${current.id}/settings`) {
      if (method === 'PUT') Object.assign(own, body);
      return { status: 200, body: levels() };
    }
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/printers' && method === 'GET') {
      return { status: 200, body: [current, ...(options.others ?? [])] };
    }
    if (path === '/api/visit') return { status: 200, body: visitResponse() };
    if (path === '/api/printer-profiles') return { status: 200, body: options.profiles ?? [] };
    if (path === '/api/printer-models') return { status: 200, body: [] };
    if (path === '/api/places') return { status: 200, body: [] };
    if (path === `/api/printers/${current.id}/connection`) {
      return {
        status: 200,
        body: {
          adapter: 'moonraker',
          baseUrl: 'http://luna.local:7125',
          hasApiKey: options.hasApiKey ?? true,
        },
      };
    }
    if (method === 'PATCH' && path === `/api/printers/${current.id}`) {
      if (options.patchStatus !== undefined) {
        return { status: options.patchStatus, body: { error: 'Refused' } };
      }
      const { name, tags, filesFromPrinterId, sensorTools } = body as Partial<PrinterView>;
      current = {
        ...current,
        ...(name === undefined ? {} : { name }),
        ...(tags ? { tags } : {}),
        ...(filesFromPrinterId === undefined ? {} : { filesFromPrinterId }),
        ...(sensorTools === undefined ? {} : { sensorTools }),
      };
      return { status: 200, body: current };
    }
    if (method === 'PUT' && path === `/api/printers/${current.id}/hidden-cameras`) {
      current = { ...current, hiddenCameras: (body as { cameras: string[] }).cameras };
      return { status: 200, body: current };
    }
    if (method === 'GET' && path === `/api/printers/${current.id}/archive-check`) {
      return {
        status: 200,
        body: { sharedLights: options.sharedLights ?? [], folderHeir: options.folderHeir ?? null },
      };
    }
    if (method === 'POST' && path === `/api/printers/${current.id}/archive`) {
      return (
        options.archiveAnswer ?? {
          status: 200,
          body: {
            id: current.id,
            name: current.name,
            modelName: null,
            imageId: null,
            archivedAt: '2026-10-31T10:00:00.000Z',
            archivedFrom: null,
            counts: { log: 0, bedMeasurements: 0, configVersions: 0 },
            sharedLightsStopped: options.sharedLights ?? [],
          },
        }
      );
    }
    if (path === `/api/printers/${current.id}/macro-candidates`) {
      return {
        status: 200,
        body: [
          { name: 'FILAMENT_IN', description: 'Loads filament at a temperature' },
          { name: 'PURR_CLEAN_NOZZLE', description: 'Wipes the nozzle on the brush' },
        ],
      };
    }
    if (path.endsWith('/light-descriptors')) return { status: 200, body: [] };
    if (path.endsWith('/light-candidates')) {
      return { status: 200, body: { pins: [], leds: [], macros: [], devices: null, strips: null } };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

function renderSettings(fetch: typeof globalThis.fetch, id = luna.id) {
  return renderAt(fetch, `/printers/${id}/settings`);
}

function renderAt(fetch: typeof globalThis.fetch, path: string) {
  const history = createMemoryHistory({ initialEntries: [path] });
  render(<App fetch={fetch} clock={clock} history={history} />);
  return history;
}

async function openSection(name: string) {
  await userEvent.setup().click(await screen.findByRole('button', { name }));
}

async function archiveLuna() {
  const user = userEvent.setup();
  await openSection('Archive');
  await user.click(await screen.findByRole('button', { name: 'Archive printer…' }));
  const dialog = await screen.findByRole('dialog', { name: 'Archive Luna?' });
  await user.click(within(dialog).getByRole('button', { name: 'Archive printer' }));
}

const lastPatch = (fetch: ReturnType<typeof serve>) =>
  fetch.calls.filter((call) => call.method === 'PATCH').at(-1)?.body;

describe('printer settings', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renames the printer and changes its tags', async () => {
    const fetch = serve(manager);
    renderSettings(fetch);
    const user = userEvent.setup();

    const name = await screen.findByLabelText('Name');
    await waitFor(() =>
      expect(screen.getByLabelText('Moonraker URL')).toHaveValue('http://luna.local:7125'),
    );
    await user.clear(name);
    await user.paste('Luna the Second');
    const tags = screen.getByLabelText('Tags');
    expect(tags).toHaveValue('big-bed');
    await user.clear(tags);
    await user.paste('big-bed, 0.6-nozzle');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PATCH',
        path: `/api/printers/${luna.id}`,
        body: { name: 'Luna the Second', tags: ['big-bed', '0.6-nozzle'] },
      }),
    );
    expect(await screen.findByText('Saved.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Luna the Second');
  });

  describe('the sections', () => {
    it('opens on the general one and shows one section at a time', async () => {
      renderSettings(serve(manager));
      expect(await screen.findByRole('textbox', { name: /Name/ })).toBeVisible();
      expect(screen.getByRole('button', { name: 'General' })).toHaveAttribute(
        'aria-current',
        'page',
      );
      expect(screen.queryByRole('textbox', { name: /Moonraker URL/ })).toBeNull();
      await openSection('Connection');
      expect(screen.getByRole('textbox', { name: /Moonraker URL/ })).toBeVisible();
      expect(screen.queryByRole('textbox', { name: /Name/ })).toBeNull();
      expect(screen.queryByRole('heading', { name: 'Archive' })).toBeNull();
    });

    it('keeps what was typed in a section while another one is open', async () => {
      const user = userEvent.setup();
      const fetch = serve(manager);
      renderSettings(fetch);
      const name = await screen.findByRole('textbox', { name: /Name/ });
      await user.clear(name);
      await user.type(name, 'Luna the Second');
      await openSection('Connection');
      const address = screen.getByRole('textbox', { name: /Moonraker URL/ });
      await user.clear(address);
      await user.type(address, 'http://luna.local:7126');
      await user.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() =>
        expect(lastPatch(fetch)).toMatchObject({
          name: 'Luna the Second',
          baseUrl: 'http://luna.local:7126',
        }),
      );
    });

    it('opens the section of a field that refuses the save', async () => {
      const user = userEvent.setup();
      const fetch = serve(manager);
      renderSettings(fetch);
      await openSection('Connection');
      await user.clear(screen.getByRole('textbox', { name: /Moonraker URL/ }));
      await openSection('General');
      await user.click(screen.getByRole('button', { name: 'Save' }));
      expect(await screen.findByRole('textbox', { name: /Moonraker URL/ })).toBeVisible();
      expect(lastPatch(fetch)).toBeUndefined();
    });
  });

  it('says a printer of a single profile also prints the copy and mirror plates of its nozzle', async () => {
    const single = printerProfile({
      name: 'Cat Tower 500 0.4 nozzle',
      nozzleDiameters: [0.4, 0.4],
    });
    const mode = (id: string, name: string, mode: 'copy' | 'mirror', variant = '0.4') =>
      printerProfile({ id, name, mode, variant, nozzleDiameters: [0.4, 0.4] });
    const profiles = [
      single,
      mode('00000000-0000-4000-8000-0000000000f1', 'Cat Tower 500 COPY MODE 0.4 nozzle', 'copy'),
      mode(
        '00000000-0000-4000-8000-0000000000f2',
        'Cat Tower 500 MIRROR MODE 0.4 nozzle',
        'mirror',
      ),
    ];
    renderSettings(serve(manager, { ...luna, profileId: single.id }, { profiles }));
    const field = await screen.findByRole('button', { name: /Profile/ });
    await waitFor(() =>
      expect(field).toHaveAccessibleDescription(
        'Also prints copy and mirror plates of this model.',
      ),
    );
    const user = userEvent.setup();
    await user.click(field);
    const names = (await screen.findAllByRole('option')).map((option) => option.textContent);
    expect(names).toEqual(['No profile', 'Cat Tower 500 0.4 nozzle']);
  });

  it('shows what the printer inherits while its own settings are empty', async () => {
    renderSettings(serve(manager));
    await openSection('Own settings');
    const own = await screen.findByRole('form', { name: 'Own settings' });
    const cooling = within(own).getByLabelText('Cooling before clearing (minutes)');
    expect(cooling).toHaveValue('');
    expect(cooling).toHaveAttribute('placeholder', '30');
    expect(cooling).toHaveAccessibleDescription(/Empty uses the model’s value: 30 minutes\./);
    const offline = within(own).getByLabelText('Report a lost connection after (minutes)');
    expect(offline).toHaveAttribute('placeholder', '5');
    expect(offline).toHaveAccessibleDescription(/Empty uses the farm value: 5 minutes\./);
    const leftOn = within(own).getByLabelText('Report a printer left on after (minutes)');
    expect(leftOn).toHaveAttribute('placeholder', '60');
    expect(leftOn).toHaveAccessibleDescription(/Empty uses the farm value: 60 minutes\./);
  });

  it('says the camera access follows the location, and saves the printer’s own', async () => {
    const fetch = serve(manager);
    renderSettings(fetch);
    await openSection('Own settings');
    const user = userEvent.setup();
    const own = await screen.findByRole('form', { name: 'Own settings' });
    const access = within(own).getByRole('radiogroup', { name: 'Camera pictures' });
    expect(access).toHaveAccessibleDescription('Follows the location: Straight from the printer');
    await user.click(within(access).getByRole('radio', { name: 'Through the server' }));
    await user.click(within(own).getByRole('button', { name: 'Save own settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: `/api/printers/${luna.id}/settings`,
        body: { cameraAccess: 'server' },
      }),
    );
  });

  it('sets the printer’s light settings, and shows its lights only with lights.manage', async () => {
    const fetch = serve(me({ ...manager, permissions: [...manager.permissions, 'lights.manage'] }));
    renderSettings(fetch);
    await openSection('Lights');
    const user = userEvent.setup();
    const own = await screen.findByRole('form', { name: 'Own settings' });
    expect(screen.getByRole('heading', { name: 'Light settings' })).toBeVisible();
    const auto = within(own).getByRole('radiogroup', { name: 'Auto light' });
    expect(auto).toHaveAccessibleDescription('Follows the farm: off');
    await user.click(within(auto).getByRole('radio', { name: 'On' }));
    expect(auto).toHaveAccessibleDescription('The farm’s value: off');
    await user.click(within(own).getByRole('button', { name: 'Save own settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: `/api/printers/${luna.id}/settings`,
        body: { lightAuto: 'on' },
      }),
    );
    expect(await screen.findByRole('heading', { name: 'Lights' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add a light' })).toBeInTheDocument();
  });

  it('keeps the printer’s lights from someone who may not change them', async () => {
    renderSettings(serve(manager));
    await openSection('Lights');
    await screen.findByRole('form', { name: 'Own settings' });
    expect(screen.queryByRole('heading', { name: 'Lights' })).toBeNull();
  });

  it('says the printer inherits from its profile when the profile sets a value', async () => {
    renderSettings(serve(manager, luna, { profileCoolingMin: 45 }));
    await openSection('Own settings');
    const own = await screen.findByRole('form', { name: 'Own settings' });
    const cooling = within(own).getByLabelText('Cooling before clearing (minutes)');
    expect(cooling).toHaveAttribute('placeholder', '45');
    expect(cooling).toHaveAccessibleDescription(/Empty uses the profile’s value: 45 minutes\./);
  });

  it('sets the printer’s own cooling time and clears it again', async () => {
    const fetch = serve(manager);
    renderSettings(fetch);
    await openSection('Own settings');
    const user = userEvent.setup();
    const own = await screen.findByRole('form', { name: 'Own settings' });
    const cooling = within(own).getByLabelText('Cooling before clearing (minutes)');

    await user.type(cooling, '10');
    await user.click(within(own).getByRole('button', { name: 'Save own settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: `/api/printers/${luna.id}/settings`,
        body: { coolingMin: 10 },
      }),
    );
    expect(await within(own).findByText('Saved.')).toBeInTheDocument();

    await user.clear(cooling);
    await user.click(within(own).getByRole('button', { name: 'Save own settings' }));
    await waitFor(() =>
      expect(fetch.calls.at(-1)).toEqual({
        method: 'PUT',
        path: `/api/printers/${luna.id}/settings`,
        body: { coolingMin: null },
      }),
    );
    await waitFor(() => expect(cooling).toHaveValue(''));
  });

  it('sets how far the printer prints on after the filament runs out', async () => {
    const fetch = serve(manager);
    renderSettings(fetch);
    await openSection('Own settings');
    const user = userEvent.setup();
    const own = await screen.findByRole('form', { name: 'Own settings' });
    const length = within(own).getByLabelText('Print on after the filament runs out (mm)');
    expect(length).toHaveAccessibleDescription(/Empty uses the farm value: 0 mm\./);
    await user.type(length, '550');
    await user.click(within(own).getByRole('button', { name: 'Save own settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: `/api/printers/${luna.id}/settings`,
        body: { runoutExtraMm: 550 },
      }),
    );
  });

  it('turns homing while the bed heats on for the printer', async () => {
    const fetch = serve(manager);
    renderSettings(fetch);
    await openSection('Scheduler');
    const user = userEvent.setup();
    const own = await screen.findByRole('form', { name: 'Own settings' });
    const field = within(own).getByRole('button', { name: /Home while the bed heats/ });
    expect(field).toHaveTextContent('Inherited: off');
    await user.click(field);
    await user.click(screen.getByRole('option', { name: 'On' }));
    await user.click(within(own).getByRole('button', { name: 'Save own settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: `/api/printers/${luna.id}/settings`,
        body: { homeWhileHeating: 'on' },
      }),
    );
  });

  it('switches the look at the bed off for a printer whose camera does not see it', async () => {
    const fetch = serve(manager);
    renderSettings(fetch);
    await openSection('Scheduler');
    const user = userEvent.setup();
    const own = await screen.findByRole('form', { name: 'Own settings' });
    const field = within(own).getByRole('button', { name: /Look at the bed before a print/ });
    expect(field).toHaveTextContent('Inherited: on');
    await user.click(field);
    await user.click(screen.getByRole('option', { name: 'Off' }));
    await user.click(within(own).getByRole('button', { name: 'Save own settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: `/api/printers/${luna.id}/settings`,
        body: { cameraBedCheck: 'off' },
      }),
    );
  });

  it('heats the nozzle for a visit only once someone switches it on, for this printer too', async () => {
    const fetch = serve(manager);
    renderSettings(fetch);
    await openSection('Own settings');
    const user = userEvent.setup();
    const own = await screen.findByRole('form', { name: 'Own settings' });
    const field = within(own).getByRole('button', { name: /Heat the nozzle for a visit/ });
    expect(field).toHaveTextContent('Inherited: Off');
    await user.click(field);
    await user.click(screen.getByRole('option', { name: 'On' }));
    await user.click(within(own).getByRole('button', { name: 'Save own settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: `/api/printers/${luna.id}/settings`,
        body: { visitNozzleHeat: 'on' },
      }),
    );
  });

  describe('the scheduler section', () => {
    it('shows the start settings', async () => {
      renderSettings(serve(manager));
      await openSection('Scheduler');
      const own = await screen.findByRole('form', { name: 'Own settings' });
      expect(within(own).getByLabelText('Bed pre-heat time (minutes)')).toBeVisible();
      expect(within(own).getByLabelText('Start mesh time (minutes)')).toBeVisible();
    });

    it('leaves the start settings out of the own settings section', async () => {
      renderSettings(serve(manager));
      await openSection('Own settings');
      const own = await screen.findByRole('form', { name: 'Own settings' });
      expect(within(own).getByLabelText('Bed pre-heat time (minutes)')).not.toBeVisible();
      expect(within(own).getByLabelText('Report a lost connection after (minutes)')).toBeVisible();
    });
  });

  it('asks before leaving with an own setting not saved', async () => {
    renderSettings(serve(manager));
    await openSection('Own settings');
    const user = userEvent.setup();
    const own = await screen.findByRole('form', { name: 'Own settings' });
    await user.type(within(own).getByLabelText('Report a lost connection after (minutes)'), '2');
    await user.click(screen.getByRole('link', { name: 'Back to Luna' }));
    expect(
      await screen.findByRole('dialog', { name: 'You have unsaved changes' }),
    ).toBeInTheDocument();
  });

  describe('the bed level check', () => {
    const putsOf = (fetch: ReturnType<typeof serve>) =>
      fetch.calls.filter((call) => call.method === 'PUT' && call.path.endsWith('/settings'));

    it('follows the model and says so, and shows the rest while the model has the check on', async () => {
      renderSettings(serve(manager, luna, { model: { bedCheck: 'on', bedLimitMm: 0.3 } }));
      await openSection('Maintenance');
      const own = await screen.findByRole('form', { name: 'Own settings' });
      const check = within(own).getByRole('radiogroup', { name: 'Bed level check' });
      expect(within(check).getByRole('radio', { name: 'Inherit' })).toBeChecked();
      expect(check).toHaveAccessibleDescription('Follows the model: on');
      const limit = within(own).getByLabelText('Controlled limit L (mm)');
      expect(limit).toHaveAttribute('placeholder', '0.3');
      expect(limit).toHaveAccessibleDescription(/Empty uses the model’s value: 0\.30 mm\./);
    });

    it('follows the profile before the model, and says so', async () => {
      renderSettings(
        serve(manager, luna, {
          model: { bedCheck: 'on', bedLimitMm: 0.3 },
          profile: { bedLimitMm: 0.25 },
        }),
      );
      await openSection('Maintenance');
      const own = await screen.findByRole('form', { name: 'Own settings' });
      const check = within(own).getByRole('radiogroup', { name: 'Bed level check' });
      expect(check).toHaveAccessibleDescription('Follows the model: on');
      const limit = within(own).getByLabelText('Controlled limit L (mm)');
      expect(limit).toHaveAttribute('placeholder', '0.25');
      expect(limit).toHaveAccessibleDescription(/Empty uses the profile’s value: 0\.25 mm\./);
    });

    it('shows one switch while the farm has the check off', async () => {
      renderSettings(serve(manager));
      await openSection('Maintenance');
      const own = await screen.findByRole('form', { name: 'Own settings' });
      expect(screen.getByRole('heading', { name: 'Maintenance' })).toBeVisible();
      const group = within(own).getByRole('group', { name: 'Bed level' });
      expect(within(group).getAllByRole('radiogroup')).toHaveLength(1);
      expect(within(group).getByRole('radio', { name: 'Inherit' })).toBeChecked();
      expect(within(group).getByRole('radiogroup')).toHaveAccessibleDescription(
        'Follows the farm: off',
      );
    });

    it('turns the check on for this printer and saves the numbers typed', async () => {
      const fetch = serve(manager);
      renderSettings(fetch);
      await openSection('Maintenance');
      const user = userEvent.setup();
      const own = await screen.findByRole('form', { name: 'Own settings' });
      const check = within(own).getByRole('radiogroup', { name: 'Bed level check' });
      await user.click(within(check).getByRole('radio', { name: 'On' }));
      await user.type(within(own).getByLabelText('Quick limit (mm)'), '0.8');
      await user.type(within(own).getByLabelText('Soak time (minutes)'), '5');
      await user.click(within(own).getByRole('button', { name: 'Save own settings' }));
      await waitFor(() =>
        expect(fetch.calls).toContainEqual({
          method: 'PUT',
          path: `/api/printers/${luna.id}/settings`,
          body: { bedCheck: 'on', bedQuickLimitMm: 0.8, bedSoakMin: 5 },
        }),
      );
      expect(await within(own).findByText('Saved.')).toBeInTheDocument();
    });

    it('binds a macro to loading with its temperature and allows a macro', async () => {
      const fetch = serve(manager);
      renderSettings(fetch);
      await openSection('Maintenance');
      const user = userEvent.setup();
      const own = await screen.findByRole('form', { name: 'Own settings' });
      expect(within(own).getByRole('combobox', { name: 'Unload filament' })).toHaveAttribute(
        'placeholder',
        'What each printer has',
      );
      await user.type(within(own).getByRole('combobox', { name: 'Load filament' }), 'FILAMENT_IN');
      await user.keyboard('{Escape}');
      const params = within(own).getAllByRole('button', { name: 'Macro parameters' });
      await user.click(params[0] as HTMLElement);
      await user.type(within(own).getByLabelText('Temperature parameter'), 'EXTRUDER_TEMP');
      await user.click(await within(own).findByRole('checkbox', { name: /PURR_CLEAN_NOZZLE/ }));
      await user.click(within(own).getByRole('button', { name: 'Save own settings' }));
      await waitFor(() =>
        expect(fetch.calls).toContainEqual({
          method: 'PUT',
          path: `/api/printers/${luna.id}/settings`,
          body: {
            loadFilamentMacro: { command: 'FILAMENT_IN', tempParam: 'EXTRUDER_TEMP' },
            allowedMacros: ['PURR_CLEAN_NOZZLE'],
          },
        }),
      );
    });

    it('sets the screw tolerance and a macro for the bed screws', async () => {
      const fetch = serve(manager);
      renderSettings(fetch);
      await openSection('Maintenance');
      const user = userEvent.setup();
      const own = await screen.findByRole('form', { name: 'Own settings' });
      const tolerance = within(own).getByLabelText('Screw tolerance, mm');
      expect(tolerance).toHaveAttribute('placeholder', '0.05');
      expect(own).toHaveTextContent('Empty uses the farm value: 0.05 mm.');
      await user.type(tolerance, '0.1');
      await user.type(within(own).getByRole('combobox', { name: 'Bed screws' }), 'PURR_SCREWS');
      await user.keyboard('{Escape}');
      await user.click(within(own).getByRole('button', { name: 'Save own settings' }));
      await waitFor(() =>
        expect(putsOf(fetch).at(-1)?.body).toEqual({
          screwsToleranceMm: 0.1,
          screwsTiltMacro: { command: 'PURR_SCREWS' },
        }),
      );
    });

    it('sets the cold pull temperatures and the manual reminder for the printer', async () => {
      const fetch = serve(manager);
      renderSettings(fetch);
      await openSection('Maintenance');
      const user = userEvent.setup();
      const own = await screen.findByRole('form', { name: 'Own settings' });
      const hot = within(own).getByLabelText('Push through at, °C');
      expect(hot).toHaveAttribute('placeholder', '250');
      expect(own).toHaveTextContent('Empty uses the farm value: 250 °C.');
      expect(within(own).getByLabelText('Pull out at, °C')).toHaveAttribute('placeholder', '90');
      await user.type(hot, '270');
      await user.type(
        within(own).getByLabelText('Remind about a printer left in manual after (minutes)'),
        '0',
      );
      await user.click(within(own).getByRole('button', { name: 'Save own settings' }));
      await waitFor(() =>
        expect(putsOf(fetch).at(-1)?.body).toEqual({ coldPullHotC: 270, manualReminderMin: 0 }),
      );
    });

    it('does not save while the command is not valid', async () => {
      const fetch = serve(manager, luna, { farm: { bedCheck: 'on' } });
      renderSettings(fetch);
      await openSection('Maintenance');
      const user = userEvent.setup();
      const own = await screen.findByRole('form', { name: 'Own settings' });
      const command = within(own).getByLabelText('Measurement command');
      expect(command).toHaveValue('');
      await user.click(command);
      await user.paste('Z_TILT_ADJUST\nG28');
      expect(
        await within(own).findByText(
          'Line 2: only named commands such as BED_MESH_CALIBRATE, no raw G-code.',
        ),
      ).toBeVisible();
      await user.click(within(own).getByRole('button', { name: 'Save own settings' }));
      expect(command).toHaveFocus();
      expect(putsOf(fetch)).toEqual([]);

      await user.clear(command);
      await user.paste('BED_MESH_CALIBRATE PROFILE=plastic_barrel');
      await user.click(within(own).getByRole('button', { name: 'Save own settings' }));
      await waitFor(() =>
        expect(putsOf(fetch).at(-1)?.body).toEqual({
          bedCommand: 'BED_MESH_CALIBRATE PROFILE=plastic_barrel',
        }),
      );
    });

    it('shows a red cross and disabled switches for a printer without a bed probe', async () => {
      const blind = printer({
        ...luna,
        bedLevel: { ...luna.bedLevel, availability: 'no_probe' },
      });
      renderSettings(serve(manager, blind, { farm: { bedCheck: 'on' } }));
      await openSection('Maintenance');
      const own = await screen.findByRole('form', { name: 'Own settings' });
      expect(await within(own).findByText('No bed probe')).toBeVisible();
      for (const name of ['Bed level check', 'Automatic controlled measurement']) {
        const group = within(own).getByRole('radiogroup', { name });
        for (const radio of within(group).getAllByRole('radio')) expect(radio).toBeDisabled();
      }
    });
  });

  it('changes the address without resending the key', async () => {
    const fetch = serve(manager);
    renderSettings(fetch);
    await openSection('Connection');
    const user = userEvent.setup();

    const url = await screen.findByLabelText('Moonraker URL');
    await waitFor(() => expect(url).toHaveValue('http://luna.local:7125'));
    await user.clear(url);
    await user.paste('http://luna.local:7126');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(lastPatch(fetch)).toEqual({
        name: 'Luna',
        tags: ['big-bed'],
        baseUrl: 'http://luna.local:7126',
      }),
    );
  });

  it('replaces the API key, or removes it only when asked', async () => {
    const fetch = serve(manager);
    renderSettings(fetch);
    await openSection('Connection');
    const user = userEvent.setup();

    await user.click(await screen.findByLabelText('New API key'));
    await user.paste('tuna-key');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(lastPatch(fetch)).toMatchObject({ apiKey: 'tuna-key' }));

    await user.click(screen.getByRole('checkbox', { name: 'Remove the API key' }));
    expect(screen.queryByLabelText('New API key')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(lastPatch(fetch)).toMatchObject({ apiKey: null }));
  });

  it('asks for a key without offering to remove one the printer does not have', async () => {
    renderSettings(serve(manager, luna, { hasApiKey: false }));
    expect(await screen.findByLabelText('API key')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Remove the API key' })).toBeNull();
  });

  it('takes the printer’s files from the folder of another printer', async () => {
    const tiger = printer({ id: '00000000-0000-4000-8000-000000000022', name: 'Tiger' });
    const fetch = serve(manager, luna, { others: [tiger] });
    renderSettings(fetch);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Files folder/ }));
    await user.click(await screen.findByRole('option', { name: 'Folder of Tiger' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(lastPatch(fetch)).toMatchObject({ filesFromPrinterId: tiger.id }));
    expect(await screen.findByText('Saved.')).toBeInTheDocument();
  });

  it('goes back to a folder of its own', async () => {
    const tiger = printer({ id: '00000000-0000-4000-8000-000000000022', name: 'Tiger' });
    const fetch = serve(manager, { ...luna, filesFromPrinterId: tiger.id }, { others: [tiger] });
    renderSettings(fetch);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Files folder/ }));
    await user.click(await screen.findByRole('option', { name: 'Its own folder' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(lastPatch(fetch)).toMatchObject({ filesFromPrinterId: null }));
  });

  it('offers no printer that takes its files from another one', async () => {
    const tiger = printer({ id: '00000000-0000-4000-8000-000000000022', name: 'Tiger' });
    const socks = printer({
      id: '00000000-0000-4000-8000-000000000023',
      name: 'Socks',
      filesFromPrinterId: tiger.id,
    });
    renderSettings(serve(manager, luna, { others: [tiger, socks] }));
    await userEvent.setup().click(await screen.findByRole('button', { name: /Files folder/ }));
    expect(await screen.findByRole('option', { name: 'Folder of Tiger' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Folder of Socks' })).not.toBeInTheDocument();
  });

  it('a printer others take their files from says so and offers no choice', async () => {
    const socks = printer({
      id: '00000000-0000-4000-8000-000000000023',
      name: 'Socks',
      filesFromPrinterId: luna.id,
    });
    renderSettings(serve(manager, luna, { others: [socks] }));
    expect(
      await screen.findByText(/This printer’s folder is shared: the same files are on Socks\./),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Files folder/ })).not.toBeInTheDocument();
  });

  describe('which head a filament sensor watches', () => {
    const tool = { spool: null, untracked: null, untrackedLast: null, empty: null };
    const sensor = (name: string) => ({
      name,
      kind: 'switch' as const,
      enabled: true,
      filamentDetected: true,
    });
    const twins = (heads: number): PrinterView => ({
      ...luna,
      tools: Array.from({ length: heads }, (_, number) => ({ ...tool, tool: number })),
      sensorTools: { attic: 0 },
      snapshot: { ...luna.snapshot, filamentSensors: [sensor('left'), sensor('right')] },
    });

    it('is chosen for each sensor of a printer with several heads', async () => {
      const fetch = serve(manager, twins(2));
      renderSettings(fetch);
      const user = userEvent.setup();
      const right = await screen.findByRole('radiogroup', { name: 'right' });
      expect(within(right).getByRole('radio', { name: 'Whole printer' })).toBeChecked();
      await user.click(within(right).getByRole('radio', { name: 'T1' }));
      await user.click(screen.getByRole('button', { name: 'Save' }));
      // The choice for a sensor the printer does not list now stays.
      await waitFor(() =>
        expect(lastPatch(fetch)).toMatchObject({ sensorTools: { attic: 0, right: 1 } }),
      );
      expect(await screen.findByText('Saved.')).toBeInTheDocument();
      await user.click(within(right).getByRole('radio', { name: 'Whole printer' }));
      await user.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(lastPatch(fetch)).toHaveProperty('sensorTools', { attic: 0 }));
    });

    it('is not asked about on a printer with one head', async () => {
      renderSettings(serve(manager, twins(1)));
      expect(await screen.findByLabelText('Name')).toBeInTheDocument();
      expect(screen.queryByRole('radiogroup', { name: 'right' })).toBeNull();
    });
  });

  it('shows the refusal of the server', async () => {
    renderSettings(serve(manager, luna, { patchStatus: 400 }));
    const user = userEvent.setup();
    await waitFor(() =>
      expect(screen.getByLabelText('Moonraker URL')).toHaveValue('http://luna.local:7125'),
    );
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Refused');
  });

  it('chooses which cameras the printer page shows, for everyone', async () => {
    const camera = {
      enabled: true,
      service: 'mjpegstreamer',
      streamFormat: 'mjpeg' as const,
      streamUrl: 'http://luna.local/webcam/?action=stream',
      snapshotUrl: null,
      rotation: 0 as const,
      flipHorizontal: false,
      flipVertical: false,
      aspectRatio: null,
    };
    const fetch = serve(manager, {
      ...luna,
      cameras: [
        { ...camera, name: 'Whisker cam' },
        { ...camera, name: 'Nozzle cam' },
      ],
      hiddenCameras: ['Nozzle cam'],
    });
    renderSettings(fetch);
    await openSection('Cameras');
    const user = userEvent.setup();
    const group = await screen.findByRole('group', { name: 'Show on the printer page' });
    const whisker = within(group).getByRole('checkbox', { name: 'Whisker cam' });
    expect(whisker).toBeChecked();
    expect(within(group).getByRole('checkbox', { name: 'Nozzle cam' })).not.toBeChecked();

    await user.click(whisker);
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: `/api/printers/${luna.id}/hidden-cameras`,
        body: { cameras: ['Nozzle cam', 'Whisker cam'] },
      }),
    );
    await waitFor(() => expect(whisker).not.toBeChecked());
  });

  it('shows the connection and what the printer can do', async () => {
    renderSettings(serve(manager));
    await openSection('Connection');
    const connection = await screen.findByRole('region', { name: 'Connection' });
    expect(connection).toHaveTextContent('Moonraker');
    expect(connection).toHaveTextContent('online');
    expect(connection).toHaveTextContent('Klipper');
    expect(connection).toHaveTextContent('ready');
    const can = screen.getByRole('region', { name: 'What it can do' });
    expect(within(can).getByText('Filament sensor')).toBeInTheDocument();
    expect(can).toHaveTextContent('Spoolman');
    expect(can).toHaveTextContent('not supported');
  });

  it('the settings page has an Archive button and no Delete button', async () => {
    renderSettings(serve(manager));
    await openSection('Archive');
    expect(await screen.findByRole('region', { name: 'Archive' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Archive printer…' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Delete/ })).toBeNull();
  });

  it('Archive is hidden without printers.archive', async () => {
    const fetch = serve(
      me({
        ...manager,
        permissions: manager.permissions.filter((permission) => permission !== 'printers.archive'),
      }),
    );
    renderSettings(fetch);
    expect(await screen.findByRole('button', { name: 'Save' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
    expect(screen.queryByText('Archive printer…')).toBeNull();
  });

  it('the dialog text says history is kept and the printer can be restored', async () => {
    renderSettings(serve(manager));
    await openSection('Archive');
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Archive printer…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Archive Luna?' });
    expect(dialog).toHaveTextContent(
      'Luna leaves the farm. Its history stays, and you can restore it from the archive.',
    );
  });

  it('warns about each shared light that goes dark', async () => {
    renderSettings(serve(manager, luna, { sharedLights: ['Rack strip', 'Shelf lamp'] }));
    await openSection('Archive');
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Archive printer…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Archive Luna?' });
    expect(
      await within(dialog).findByText(
        'Rack strip goes dark until you pick another printer to switch it.',
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText('Shelf lamp goes dark until you pick another printer to switch it.'),
    ).toBeInTheDocument();
  });

  it('names the printer that takes over a shared folder', async () => {
    renderSettings(serve(manager, luna, { folderHeir: 'Socks' }));
    await openSection('Archive');
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Archive printer…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Archive Luna?' });
    expect(
      await within(dialog).findByText('Socks takes over the files folder Luna shares.'),
    ).toBeInTheDocument();
  });

  it('confirming calls the archive request and returns to the farm', async () => {
    const fetch = serve(manager);
    const history = renderSettings(fetch);
    await archiveLuna();

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: `/api/printers/${luna.id}/archive`,
        body: undefined,
      }),
    );
    expect(fetch.calls.some((call) => call.method === 'DELETE')).toBe(false);
    await waitFor(() => expect(history.location.pathname).toBe('/'));
  });

  it('a 409 printing answer is shown as "Wait for the print to finish"', async () => {
    const fetch = serve(manager, luna, {
      archiveAnswer: {
        status: 409,
        body: { error: 'The printer is printing.', code: 'printing', state: 'printing' },
      },
    });
    const history = renderSettings(fetch);
    await archiveLuna();

    const dialog = await screen.findByRole('dialog', { name: 'Archive Luna?' });
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Luna is printing. Wait for the print to finish, then archive it.',
    );
    expect(history.location.pathname).toBe(`/printers/${luna.id}/settings`);
  });

  it('asks in Ukrainian before archiving', async () => {
    activateLocale('uk');
    renderSettings(serve(manager));
    await openSection('Архів');
    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: 'Архівувати принтер…' }));
    expect(await screen.findByRole('dialog', { name: 'Архівувати Luna?' })).toBeInTheDocument();
  });

  it('leads back to the printer', async () => {
    renderSettings(serve(manager));
    expect(await screen.findByRole('link', { name: 'Back to Luna' })).toHaveAttribute(
      'href',
      `/printers/${luna.id}`,
    );
  });

  it('is closed to whoever cannot manage printers, without asking for the connection', async () => {
    const fetch = serve(me());
    renderSettings(fetch);
    expect(
      await screen.findByText('Changing a printer needs the printers.manage permission.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(fetch.calls.some((call) => call.path.endsWith('/connection'))).toBe(false);
  });

  describe('a person who may only archive', () => {
    const archivist = me({
      roles: ['archivist'],
      permissions: ['printers.archive', 'printers.view'],
    });

    it('shows a person who may only archive the Archive section and nothing else', async () => {
      const fetch = serve(archivist);
      renderSettings(fetch);
      expect(await screen.findByRole('heading', { name: 'Luna settings' })).toBeInTheDocument();
      expect(
        screen.getByText('Changing a printer needs the printers.manage permission.'),
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Archive printer…' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Cameras' })).toBeNull();
      expect(
        fetch.calls.some(
          ({ path }) =>
            path.endsWith('/connection') || path.includes('/models') || path.includes('/profiles'),
        ),
      ).toBe(false);
    });

    it('archives from the settings with printers.archive alone', async () => {
      const fetch = serve(archivist);
      const history = renderSettings(fetch);
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: 'Archive printer…' }));
      const dialog = await screen.findByRole('dialog', { name: 'Archive Luna?' });
      await user.click(within(dialog).getByRole('button', { name: 'Archive printer' }));
      await waitFor(() =>
        expect(fetch.calls).toContainEqual({
          method: 'POST',
          path: `/api/printers/${luna.id}/archive`,
          body: undefined,
        }),
      );
      await waitFor(() => expect(history.location.pathname).toBe('/'));
    });
  });

  it('says where deleting happens to a person who may delete', async () => {
    const text =
      'To delete a printer for good, archive it first. Its page in the archive has the delete button.';
    const { unmount } = render(
      <App
        fetch={serve(me({ ...manager, permissions: [...manager.permissions, 'printers.delete'] }))}
        clock={clock}
        history={createMemoryHistory({ initialEntries: [`/printers/${luna.id}/settings`] })}
      />,
    );
    await openSection('Archive');
    expect(await screen.findByText(text)).toBeInTheDocument();
    unmount();
    renderSettings(serve(manager));
    await openSection('Archive');
    expect(screen.queryByText(text)).toBeNull();
  });

  it('opened from the farm edit mode, leads back there', async () => {
    const { unmount } = render(
      <App
        fetch={serve(manager)}
        clock={clock}
        history={createMemoryHistory({ initialEntries: ['/farm/edit'] })}
      />,
    );
    // The tile is a drag source; its link is followed by its address rather than a click.
    const href = (await screen.findByRole('link', { name: 'Settings of Luna' })).getAttribute(
      'href',
    );
    expect(href).toBe(`/printers/${luna.id}/settings?from=farm-edit`);
    unmount();

    const history = renderAt(serve(manager), href as string);
    const back = await screen.findByRole('link', { name: 'Back to editing the farm' });
    expect(back).toHaveAttribute('href', '/farm/edit');
    await userEvent.setup().click(back);
    await waitFor(() => expect(history.location.pathname).toBe('/farm/edit'));
  });

  it('opened from the farm edit mode, returns there after archiving the printer', async () => {
    const history = renderAt(serve(manager), `/printers/${luna.id}/settings?from=farm-edit`);
    await archiveLuna();
    await waitFor(() => expect(history.location.pathname).toBe('/farm/edit'));
  });

  it('opened from the printer page, leads back to it', async () => {
    const history = renderAt(serve(manager), `/printers/${luna.id}`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('link', { name: 'Printer settings' }));
    const back = await screen.findByRole('link', { name: 'Back to Luna' });
    expect(back).toHaveAttribute('href', `/printers/${luna.id}`);
    await user.click(back);
    await waitFor(() => expect(history.location.pathname).toBe(`/printers/${luna.id}`));
  });

  it('opened from the printer page, goes to the farm after archiving it, as that page is gone', async () => {
    const history = renderAt(serve(manager), `/printers/${luna.id}/settings?from=printer`);
    await archiveLuna();
    await waitFor(() => expect(history.location.pathname).toBe('/'));
  });

  it('takes an unknown origin as opened directly', async () => {
    renderAt(serve(manager), `/printers/${luna.id}/settings?from=elsewhere`);
    expect(await screen.findByRole('link', { name: 'Back to Luna' })).toHaveAttribute(
      'href',
      `/printers/${luna.id}`,
    );
  });

  it('names the way back to the edit mode in Ukrainian', async () => {
    activateLocale('uk');
    renderAt(serve(manager), `/printers/${luna.id}/settings?from=farm-edit`);
    expect(await screen.findByRole('link', { name: 'Назад до редагування ферми' })).toHaveAttribute(
      'href',
      '/farm/edit',
    );
  });

  it('says so when there is no such printer', async () => {
    renderSettings(serve(manager), '00000000-0000-4000-8000-000000000099');
    expect(await screen.findByText('There is no such printer.')).toBeInTheDocument();
  });
});
