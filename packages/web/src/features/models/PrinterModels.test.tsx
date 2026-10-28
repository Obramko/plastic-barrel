import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import type { PrinterModel, PrinterProfile } from '../../app/api.ts';
import { activateLocale } from '../../i18n/i18n.ts';
import {
  fakeFetch,
  me,
  printerModel,
  printerProfile,
  rectangle,
  TEST_NOW,
  visitPlan,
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
function serve(start: { models?: PrinterModel[]; profiles?: PrinterProfile[] } = {}) {
  let models = start.models ?? [printerModel()];
  let profiles = start.profiles ?? [printerProfile()];
  return fakeFetch((method, path, body, query) => {
    if (path === '/api/auth/me') return { status: 200, body: manager };
    if (path === '/api/printers') return { status: 200, body: [] };
    if (path === '/api/visit') return { status: 200, body: visitPlan() };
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
        },
      }),
    );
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
    const variant = within(dialog).getByRole('radiogroup', { name: 'Nozzle variant' });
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
    const type = within(dialog).getByRole('radiogroup', { name: 'Nozzle type' });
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
