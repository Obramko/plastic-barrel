import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import type { Me } from '../../app/api.ts';
import {
  fakeFetch,
  me,
  PRODUCTION_VIEWS,
  printer,
  printerProfile,
  TEST_NOW,
} from '../../test/fixtures.ts';

const clock = new FakeClock(TEST_NOW);

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const CAT_TOWER = printerProfile({
  id: '00000000-0000-4000-8000-0000000000e1',
  name: 'Cat Tower 0.4',
});
const LUNA = '00000000-0000-4000-8000-00000000b001';
const HANDLE = '00000000-0000-4000-8000-00000000a001';
const WANDS = '00000000-0000-4000-8000-00000000c002';
const BLACK = '00000000-0000-4000-8000-00000000d001';
const UPLOAD = '00000000-0000-4000-8000-00000000f001';

const confirmer = me({
  username: 'mittens',
  permissions: ['printers.view', ...PRODUCTION_VIEWS, 'files.upload', 'files.confirm'],
});
const staff = me({
  username: 'tabby',
  permissions: [
    'printers.view',
    ...PRODUCTION_VIEWS,
    'files.upload',
    'files.confirm',
    'catalog.manage',
    'prints.start',
  ],
});

const objects = ['mouse_1', 'ear_1', 'ear_2'];

/** A file of a laser mouse for no plate yet, waiting in "Files that need attention". */
function upload(overrides: Record<string, unknown> = {}) {
  return {
    id: UPLOAD,
    originalName: 'Laser mouse.gcode',
    source: 'browser',
    sentBy: confirmer.id,
    sentByName: 'mittens',
    slicerEndpointId: null,
    sourcePrinterId: null,
    sourcePath: null,
    printRequested: false,
    hasProject: false,
    slicerPlate: null,
    slicerLink: null,
    state: 'waiting',
    reasons: [],
    analysis: {
      slicer: { family: 'prusa', name: 'OrcaSlicer', version: '2.2.0' },
      printTimeS: 2700,
      printer: {
        settingsId: 'Cat Tower 0.4',
        model: 'Cat Tower',
        variant: '0.4',
        nozzleDiametersMm: [0.4],
      },
      slots: [
        {
          slot: 0,
          profileName: 'Cat PLA Black',
          material: 'PLA',
          grams: 12.4,
          firstLayerBedC: 60,
          feed: 'tool',
        },
      ],
      pauseChanges: [],
      objects: objects.map((name) => ({ name, outline: null })),
      idexMode: null,
      thumbnail: null,
    },
    proposal: {
      profileId: CAT_TOWER.id,
      plateId: null,
      newPlateName: 'Laser mouse',
      objectMap: objects.map((object) => ({
        object,
        partId: null,
        newPartName: object.startsWith('ear') ? 'Ear' : 'Shell',
      })),
      mismatch: null,
    },
    versionId: null,
    createdAt: '2026-10-26T02:50:00.000Z',
    decidedAt: null,
    thumbnailUrl: null,
    candidates: {
      profiles: [{ id: CAT_TOWER.id, name: 'Cat Tower 0.4', modelName: 'Cat Tower' }],
      plates: [
        {
          id: WANDS,
          name: 'Wand handles x4',
          printerProfileId: CAT_TOWER.id,
          requiredTags: [],
          service: false,
          newest: { number: 3, objects: [{ name: 'handle_1', partId: HANDLE }] },
        },
      ],
      parts: [{ id: HANDLE, name: 'Wand handle' }],
      filamentProfiles: [
        { id: BLACK, name: 'Cat PLA Black', printerProfileId: CAT_TOWER.id, material: 'PLA' },
      ],
    },
    ...overrides,
  };
}

function preview() {
  return {
    allocation: [],
    spool: {
      id: '42',
      filamentId: '7',
      material: 'PLA',
      colour: 'FFCC00',
      remainingG: 640,
      source: 'spoolman',
    },
    tools: [],
    warnings: [],
    runout: [],
    block: null,
    power: { free: true, source: 'Cat room socket' },
    hurdles: [],
    refusals: [],
    bedOverrun: null,
    strayHeat: false,
    batches: [],
    names: { parts: {}, profiles: {} },
    oneOff: { durationS: 2700, bedTempC: 60, grams: 12.4 },
  };
}

function serve({
  user = confirmer,
  file = upload(),
}: {
  user?: Me;
  file?: ReturnType<typeof upload>;
} = {}) {
  let detail = file;
  return fakeFetch((method, path, _body, query) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/settings') {
      const values = { language: 'en', timeZone: 'UTC', stockFeature: 'on' };
      return { status: 200, body: { farm: values, mine: {}, effective: values } };
    }
    if (path === '/api/printers') {
      return { status: 200, body: [printer({ id: LUNA, name: 'Luna', profileId: CAT_TOWER.id })] };
    }
    if (path === '/api/printer-profiles') return { status: 200, body: [CAT_TOWER] };
    if (path === `/api/printers/${LUNA}/start-preview`) {
      return query.get('uploadId') === UPLOAD ? { status: 200, body: preview() } : { status: 400 };
    }
    if (path === `/api/uploads/${UPLOAD}` && method === 'GET') return { status: 200, body: detail };
    if (path === `/api/uploads/${UPLOAD}/one-off` && method === 'POST') {
      detail = { ...detail, state: 'one_off' };
      return { status: 200, body: detail };
    }
    if (path === `/api/uploads/${UPLOAD}/confirm` && method === 'POST') {
      return {
        status: 201,
        body: { id: '00000000-0000-4000-8000-0000000f0001', number: 1, plateId: WANDS },
      };
    }
    if (path === '/api/uploads') {
      return { status: 200, body: detail.state === 'waiting' ? [detail] : [] };
    }
    if (path === '/api/one-off-files') return { status: 200, body: [] };
    if (
      [
        '/api/notifications',
        '/api/places',
        '/api/orders',
        '/api/products',
        '/api/parts',
        '/api/plates',
        '/api/imports',
      ].includes(path)
    ) {
      return { status: 200, body: [] };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

function renderAt(path: string, fetch: typeof globalThis.fetch) {
  render(
    <App fetch={fetch} clock={clock} history={createMemoryHistory({ initialEntries: [path] })} />,
  );
}

async function choosePlate(
  user: ReturnType<typeof userEvent.setup>,
  dialog: HTMLElement,
  name: RegExp,
) {
  await user.click(within(dialog).getByRole('button', { name: /Show the plates/ }));
  await user.click(await screen.findByRole('option', { name }));
}

describe('Print once in Link the file', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('offers Print once beside the plates and a new plate', async () => {
    const user = userEvent.setup();
    renderAt(`/plates?link=${UPLOAD}`, serve());
    const dialog = await screen.findByRole('dialog', { name: 'Link the file' });
    await within(dialog).findByRole('heading', { name: 'Which part is each object' });
    await user.click(within(dialog).getByRole('button', { name: /Show the plates/ }));
    expect(await screen.findByRole('option', { name: /Wand handles x4/ })).toBeVisible();
    expect(screen.getByRole('option', { name: 'A new plate' })).toBeVisible();
    expect(screen.getByRole('option', { name: /Print once/ })).toBeVisible();
  });

  it('keeps the file one-off and closes for a person who does not start prints', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderAt(`/plates?link=${UPLOAD}`, fetch);
    const dialog = await screen.findByRole('dialog', { name: 'Link the file' });
    await within(dialog).findByRole('heading', { name: 'Which part is each object' });
    await choosePlate(user, dialog, /Print once/);
    expect(within(dialog).getByRole('combobox', { name: 'Plate' })).toHaveValue('Print once');
    expect(
      within(dialog).getByText(
        'No plate and no parts. The file stays on the farm among one-off files.',
      ),
    ).toBeVisible();
    // A one-off file maps nothing, names no plate and keeps no profile choice.
    expect(within(dialog).queryByRole('heading', { name: 'Which part is each object' })).toBeNull();
    expect(within(dialog).queryByRole('heading', { name: 'Filament slots' })).toBeNull();
    expect(within(dialog).queryByRole('radiogroup', { name: 'Name of the plate' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: /Printer profile/ })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Keep as a one-off file' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(
      fetch.calls.some(
        (call) => call.method === 'POST' && call.path === `/api/uploads/${UPLOAD}/one-off`,
      ),
    ).toBe(true);
    expect(fetch.calls.some((call) => call.path === `/api/uploads/${UPLOAD}/confirm`)).toBe(false);
  });

  it('opens the printers of the file’s profile for a person who starts prints', async () => {
    const user = userEvent.setup();
    const fetch = serve({ user: staff });
    renderAt(`/plates?link=${UPLOAD}`, fetch);
    const dialog = await screen.findByRole('dialog', { name: 'Link the file' });
    await within(dialog).findByRole('heading', { name: 'Which part is each object' });
    await choosePlate(user, dialog, /Print once/);
    await user.click(within(dialog).getByRole('button', { name: 'Print once…' }));
    const chooser = await screen.findByRole('dialog', { name: 'Print Laser mouse.gcode once' });
    expect(await within(chooser).findByRole('radio', { name: /Luna/ })).toBeInTheDocument();
    expect(
      fetch.calls.some(
        (call) => call.method === 'POST' && call.path === `/api/uploads/${UPLOAD}/one-off`,
      ),
    ).toBe(true);
  });

  it('has no Print once for a file that is one-off already', async () => {
    const user = userEvent.setup();
    renderAt(`/plates?link=${UPLOAD}`, serve({ file: upload({ state: 'one_off' }) }));
    const dialog = await screen.findByRole('dialog', { name: 'Link the file' });
    await within(dialog).findByRole('heading', { name: 'Which part is each object' });
    await user.click(within(dialog).getByRole('button', { name: /Show the plates/ }));
    await screen.findByRole('option', { name: 'A new plate' });
    expect(screen.queryByRole('option', { name: /Print once/ })).toBeNull();
  });
});

describe('A service plate in Link the file', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('makes a new plate a service plate, with no part map and no products', async () => {
    const user = userEvent.setup();
    const fetch = serve({ user: staff });
    renderAt(`/plates?link=${UPLOAD}`, fetch);
    const dialog = await screen.findByRole('dialog', { name: 'Link the file' });
    await within(dialog).findByRole('heading', { name: 'Products' });
    const box = within(dialog).getByRole('checkbox', { name: 'Service plate, no parts' });
    expect(box).not.toBeChecked();
    await user.click(box);
    expect(within(dialog).queryByRole('heading', { name: 'Which part is each object' })).toBeNull();
    expect(within(dialog).queryByRole('heading', { name: 'Products' })).toBeNull();
    expect(within(dialog).getByRole('heading', { name: 'Filament slots' })).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Create the plate' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const confirm = fetch.calls.find((call) => call.path === `/api/uploads/${UPLOAD}/confirm`);
    expect(confirm?.body).toMatchObject({
      service: true,
      plate: { name: 'Laser mouse', requiredTags: [] },
      objects: objects.map((object) => ({ object, partId: null })),
    });
    expect(confirm?.body).not.toHaveProperty('products');
    expect(confirm?.body).not.toHaveProperty('roles');
  });

  it('ticks the box when the slicer asked for a service plate', async () => {
    renderAt(
      `/plates?link=${UPLOAD}`,
      serve({
        file: upload({
          source: 'slicer',
          slicerPlate: {
            projectName: 'Cat wand',
            plateKey: '#2',
            remember: false,
            newPlateName: 'Bed sweep',
            service: true,
          },
        }),
      }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Link the file' });
    expect(
      await within(dialog).findByRole('checkbox', { name: 'Service plate, no parts' }),
    ).toBeChecked();
    expect(within(dialog).queryByRole('heading', { name: 'Which part is each object' })).toBeNull();
  });

  it('has no box for a version of a plate that exists', async () => {
    const user = userEvent.setup();
    renderAt(`/plates?link=${UPLOAD}`, serve());
    const dialog = await screen.findByRole('dialog', { name: 'Link the file' });
    await within(dialog).findByRole('checkbox', { name: 'Service plate, no parts' });
    await choosePlate(user, dialog, /Wand handles x4/);
    expect(within(dialog).queryByRole('checkbox', { name: 'Service plate, no parts' })).toBeNull();
  });

  it('marks a service plate among the plates and says so once it is chosen', async () => {
    const user = userEvent.setup();
    const base = upload();
    renderAt(
      `/plates?link=${UPLOAD}`,
      serve({
        file: upload({
          candidates: {
            ...base.candidates,
            plates: [
              ...base.candidates.plates,
              {
                ...base.candidates.plates[0],
                id: '00000000-0000-4000-8000-00000000c003',
                name: 'Bed sweep',
                service: true,
              },
            ],
          },
        }),
      }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Link the file' });
    await within(dialog).findByRole('heading', { name: 'Which part is each object' });
    await user.click(within(dialog).getByRole('button', { name: /Show the plates/ }));
    expect(await screen.findByRole('option', { name: /Bed sweep/ })).toHaveTextContent(
      'service, no parts',
    );
    expect(screen.getByRole('option', { name: /Wand handles x4/ })).not.toHaveTextContent(
      'service',
    );
    await user.click(screen.getByRole('option', { name: /Bed sweep/ }));
    expect(within(dialog).getByRole('combobox', { name: 'Plate' })).toHaveAccessibleDescription(
      /^A service plate, so the file gives no parts\. New prints use version 4/,
    );
  });

  it('maps no parts for the next version of a service plate', async () => {
    const user = userEvent.setup();
    const base = upload();
    const fetch = serve({
      file: upload({
        proposal: { ...base.proposal, plateId: WANDS },
        candidates: {
          ...base.candidates,
          plates: [{ ...base.candidates.plates[0], name: 'Bed sweep', service: true }],
        },
      }),
    });
    renderAt(`/plates?link=${UPLOAD}`, fetch);
    const dialog = await screen.findByRole('dialog', { name: 'Link the file' });
    expect(await within(dialog).findByRole('combobox', { name: 'Plate' })).toHaveValue(
      'Bed sweep: version 4',
    );
    expect(within(dialog).queryByRole('heading', { name: 'Which part is each object' })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Create version 4' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const confirm = fetch.calls.find((call) => call.path === `/api/uploads/${UPLOAD}/confirm`);
    expect(confirm?.body).toMatchObject({
      plate: { id: WANDS },
      objects: objects.map((object) => ({ object, partId: null })),
    });
    expect(confirm?.body).not.toHaveProperty('service');
  });
});
