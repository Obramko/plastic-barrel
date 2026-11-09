import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import type { Me } from '../../app/api.ts';
import { fakeFetch, me, PRODUCTION_VIEWS, TEST_NOW } from '../../test/fixtures.ts';

const clock = new FakeClock(TEST_NOW);

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const HANDLE = '00000000-0000-4000-8000-00000000a001';
const CLIP_A = '00000000-0000-4000-8000-00000000a002';
const CLIP_B = '00000000-0000-4000-8000-00000000a003';
const MOUSE = '00000000-0000-4000-8000-00000000a004';
const WAND = '00000000-0000-4000-8000-00000000b001';
const MOUSE_KIT = '00000000-0000-4000-8000-00000000b002';
const SHOP = '00000000-0000-4000-8000-00000000c001';
const MAIN = '00000000-0000-4000-8000-00000000d001';
const BLACK = '00000000-0000-4000-8000-00000000e001';
const GREY = '00000000-0000-4000-8000-00000000e002';
const ORDER = '00000000-0000-4000-8000-00000000f001';
const BATCH_1 = '00000000-0000-4000-8000-00000000f101';
const BATCH_2 = '00000000-0000-4000-8000-00000000f102';
const BATCH_3 = '00000000-0000-4000-8000-00000000f103';

const manager = me({
  username: 'tabby',
  permissions: [
    'printers.view',
    ...PRODUCTION_VIEWS,
    'orders.manage',
    'batches.close',
    'stock.adjust',
  ],
});

const parts = [
  { id: HANDLE, name: 'Wand handle', archived: false, imageId: null, roles: [role('r-handle')] },
  { id: CLIP_A, name: 'Feather clip A', archived: false, imageId: null, roles: [role('r-clip-a')] },
  { id: CLIP_B, name: 'Feather clip B', archived: false, imageId: null, roles: [role('r-clip-b')] },
  {
    id: MOUSE,
    name: 'Laser mouse',
    archived: false,
    imageId: null,
    roles: [role('r-body', 'body', 0), role('r-ears', 'ears', 1)],
  },
];

function role(id: string, name = '', position = 0) {
  return { id, name, position };
}

const products = [
  {
    id: WAND,
    name: 'Cat wand',
    customerId: SHOP,
    archived: false,
    lines: [
      { partId: HANDLE, quantity: 1, margin: null },
      { partId: CLIP_A, quantity: 1, margin: { kind: 'count', value: 1 } },
      { partId: CLIP_B, quantity: 1, margin: { kind: 'count', value: 2 } },
    ],
  },
  {
    id: MOUSE_KIT,
    name: 'Laser mouse',
    customerId: SHOP,
    archived: false,
    lines: [{ partId: MOUSE, quantity: 1, margin: null }],
  },
];

/** Spoolman filaments with their material, named colour and colour distance to #000000. */
const filaments = [
  { id: '1', name: 'Furball PLA Black', material: 'PLA', named: BLACK, distance: 1.6 },
  { id: '2', name: 'Catnip PLA Matte Black', material: 'PLA', named: BLACK, distance: 4 },
  { id: '3', name: 'Catnip PLA Midnight', material: 'PLA', named: null, distance: 14.1 },
  { id: '4', name: 'Furball PLA Charcoal', material: 'PLA', named: GREY, distance: 15.8 },
  { id: '5', name: 'Furball PETG Black', material: 'PETG', named: BLACK, distance: 2 },
];

interface PreviewBody {
  materials?: string[] | null;
  mode: 'any' | 'named' | 'hex' | 'filament';
  values: string[];
  deltaE?: number;
}

/** What the server's preview answers, worked out from the filaments above. */
function preview(body: PreviewBody) {
  const fits = (filament: (typeof filaments)[number]) =>
    body.mode === 'filament' ||
    body.materials === null ||
    (body.materials ?? []).includes(filament.material);
  const describe = (filament: (typeof filaments)[number]) => ({
    id: filament.id,
    name: filament.name,
    colourHex: '111111',
    inSpoolman: true,
    spools: [{ id: `s${filament.id}`, remainingG: 500 }],
  });
  const groups =
    body.mode === 'any'
      ? [{ value: null, filaments: filaments.filter(fits).map(describe) }]
      : body.values.map((value) => ({
          value,
          filaments: filaments
            .filter((filament) =>
              body.mode === 'named'
                ? filament.named === value
                : body.mode === 'hex'
                  ? filament.distance <= (body.deltaE ?? 5)
                  : filament.id === value,
            )
            .filter(fits)
            .map(describe),
        }));
  return groups;
}

function order(overrides: object = {}) {
  return {
    id: ORDER,
    name: 'Cat wands for Purr Pet Shop',
    queueId: MAIN,
    priority: 1,
    deadline: '2026-11-20T21:59:00.000Z',
    customerId: SHOP,
    target: { kind: 'product', productId: WAND, kits: 20 },
    batchSize: 5,
    state: 'active',
    parts: [
      {
        partId: HANDLE,
        margin: null,
        rules: [
          { roleId: 'r-handle', materials: ['PLA'], mode: 'named', values: [BLACK], mixing: false },
        ],
      },
    ],
    createdAt: '2026-10-20T10:00:00.000Z',
    batches: [
      {
        id: BATCH_1,
        number: 1,
        quantity: 5,
        state: 'closed',
        parts: [line(HANDLE, 0, 0, 0, 0), line(CLIP_A, 0, 0, 0, 0), line(CLIP_B, 0, 0, 0, 0)],
      },
      {
        id: BATCH_2,
        number: 2,
        quantity: 5,
        state: 'complete',
        parts: [line(HANDLE, 0, 5, 0, 0), line(CLIP_A, 1, 7, 0, 0), line(CLIP_B, 2, 7, 0, 0)],
      },
      {
        id: BATCH_3,
        number: 3,
        quantity: 5,
        state: 'open',
        parts: [line(HANDLE, 0, 3, 2, 0), line(CLIP_A, 1, 2, 0, 4), line(CLIP_B, 2, 0, 0, 7)],
      },
    ],
    demand: {},
    ...overrides,
  };
}

function line(partId: string, margin: number, have: number, running: number, remaining: number) {
  return { partId, required: 5, margin, have, running, remaining };
}

interface Options {
  user?: Me;
  stock?: 'on' | 'off';
  language?: 'en' | 'uk';
  spoolman?: 'available' | 'unavailable' | 'unconfigured' | 'rejected';
}

function serve(options: Options = {}) {
  const { user = manager, stock = 'on', language = 'en', spoolman = 'available' } = options;
  const settings = {
    farm: { language, timeZone: 'UTC', stockFeature: stock, colourMatchDeltaE: 5 },
    mine: {},
    effective: { language, timeZone: 'UTC', stockFeature: stock, colourMatchDeltaE: 5 },
  };
  return fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/settings') return { status: 200, body: settings };
    if (['/api/notifications', '/api/printers', '/api/places'].includes(path)) {
      return { status: 200, body: [] };
    }
    if (path === '/api/parts') return { status: 200, body: parts };
    if (path === '/api/products') return { status: 200, body: products };
    if (path === '/api/customers') {
      return { status: 200, body: [{ id: SHOP, name: 'Purr Pet Shop', archived: false }] };
    }
    if (path === '/api/queues') {
      return { status: 200, body: [{ id: MAIN, name: 'Main', priority: 1 }] };
    }
    if (path === '/api/named-colours') {
      return {
        status: 200,
        body: [
          { id: BLACK, name: 'black', hex: '111111', filamentIds: ['1', '2', '5'] },
          { id: GREY, name: 'grey', hex: '888888', filamentIds: ['4'] },
        ],
      };
    }
    if (path === '/api/spoolman/filaments') {
      return {
        status: 200,
        body: {
          spoolman,
          total: filaments.length,
          filaments: filaments.map((filament) => ({
            id: filament.id,
            name: filament.name,
            vendor: null,
            material: filament.material,
            colourHex: '111111',
            multiColourHexes: null,
            multiColourKind: null,
            namedColour: null,
          })),
        },
      };
    }
    if (path === '/api/colour-rules/preview') {
      const groups = spoolman === 'available' ? preview(body as PreviewBody) : [];
      return { status: 200, body: { spoolman, groups } };
    }
    if (path === '/api/orders' && method === 'GET') return { status: 200, body: [order()] };
    if (path === '/api/orders' && method === 'POST') return { status: 201, body: order() };
    if (path === `/api/orders/${ORDER}`) return { status: 200, body: order() };
    if (path === `/api/orders/${ORDER}/settings`) return { status: 200, body: {} };
    if (path.startsWith('/api/batches/')) return { status: 200, body: order() };
    if (path === '/api/stock') return { status: 200, body: [] };
    return { status: 404, body: { error: 'Not found' } };
  });
}

function renderAt(path: string, fetch: typeof globalThis.fetch) {
  return render(
    <App fetch={fetch} clock={clock} history={createMemoryHistory({ initialEntries: [path] })} />,
  );
}

function writes(fetch: ReturnType<typeof serve>) {
  return fetch.calls.filter((call) => call.method !== 'GET' && !call.path.endsWith('/preview'));
}

function previews(fetch: ReturnType<typeof serve>) {
  return fetch.calls.filter((call) => call.path === '/api/colour-rules/preview');
}

/** The rule blocks of the order form, by their headings. */
async function blocks() {
  const colours = await screen.findByRole('region', { name: 'Colours' });
  await within(colours).findAllByRole('group', { name: 'Material' });
  // The blocks carry their name; the preview inside each is a region named by its heading.
  return within(colours)
    .getAllByRole('region')
    .filter((region) => region.hasAttribute('aria-label'));
}

async function chooseProduct(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(await screen.findByRole('button', { name: /Product/ }));
  await user.click(await screen.findByRole('option', { name }));
}

describe('order screens', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('lists orders with their target, closed kits, deadline and priority', async () => {
    renderAt('/orders', serve());
    // The first page of a file loads its lazy route, which takes a while on a busy machine.
    const link = await screen.findByRole(
      'link',
      { name: /Cat wands for Purr Pet Shop/ },
      { timeout: 5000 },
    );
    const row = link.closest('tr');
    expect(row).toHaveTextContent('Cat wand ×20');
    expect(row).toHaveTextContent('5 of 20');
    // The app's English formats dates the US way.
    expect(row).toHaveTextContent('Nov 20');
    expect(screen.getByRole('link', { name: 'New order' })).toBeInTheDocument();
  });

  it('the order form has one rule block per colour of a part', async () => {
    const user = userEvent.setup();
    renderAt('/orders/new', serve());
    await chooseProduct(user, 'Cat wand');
    expect((await blocks()).map((block) => block.getAttribute('aria-label'))).toEqual([
      'Wand handle',
      'Feather clip A',
      'Feather clip B',
    ]);
    await chooseProduct(user, 'Laser mouse');
    await waitFor(async () =>
      expect((await blocks()).map((block) => block.getAttribute('aria-label'))).toEqual([
        'Laser mouse, body',
        'Laser mouse, ears',
      ]),
    );
  });

  it('a rule cannot be saved without a material', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderAt('/orders/new', fetch);
    await chooseProduct(user, 'Laser mouse');
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Laser mice for Purr Pet Shop');
    const [body, ears] = await blocks();
    await user.click(within(body as HTMLElement).getByRole('checkbox', { name: 'PLA' }));
    await user.click(within(body as HTMLElement).getByRole('radio', { name: 'Any filament' }));
    await user.click(within(ears as HTMLElement).getByRole('radio', { name: 'Any filament' }));
    await user.click(screen.getByRole('button', { name: 'Create order' }));
    expect(
      await within(ears as HTMLElement).findByText(
        'Choose at least one material, or Any material.',
      ),
    ).toBeInTheDocument();
    expect(writes(fetch)).toEqual([]);

    await user.click(within(ears as HTMLElement).getByRole('checkbox', { name: 'Any material' }));
    await user.click(screen.getByRole('button', { name: 'Create order' }));
    await waitFor(() => expect(writes(fetch)).toHaveLength(1));
    expect(writes(fetch)[0]).toMatchObject({
      method: 'POST',
      path: '/api/orders',
      body: {
        name: 'Laser mice for Purr Pet Shop',
        target: { kind: 'product', productId: MOUSE_KIT, kits: 10 },
        parts: [
          {
            partId: MOUSE,
            margin: null,
            rules: [
              { roleId: 'r-body', materials: ['PLA'], mode: 'any', values: [], mixing: false },
              { roleId: 'r-ears', materials: null, mode: 'any', values: [], mixing: false },
            ],
          },
        ],
      },
    });
  });

  it('material chips take several at once', async () => {
    const user = userEvent.setup();
    renderAt('/orders/new', serve());
    const [first] = await blocks();
    const block = within(first as HTMLElement);
    await user.click(block.getByRole('checkbox', { name: 'PLA' }));
    await user.click(block.getByRole('checkbox', { name: 'PETG' }));
    expect(block.getByRole('checkbox', { name: 'PLA' })).toBeChecked();
    expect(block.getByRole('checkbox', { name: 'PETG' })).toBeChecked();
  });

  it('Any material clears the other chips and ticking a material clears Any material', async () => {
    const user = userEvent.setup();
    renderAt('/orders/new', serve());
    const [first] = await blocks();
    const block = within(first as HTMLElement);
    await user.click(block.getByRole('checkbox', { name: 'PLA' }));
    await user.click(block.getByRole('checkbox', { name: 'PETG' }));
    await user.click(block.getByRole('checkbox', { name: 'Any material' }));
    expect(block.getByRole('checkbox', { name: 'Any material' })).toBeChecked();
    expect(block.getByRole('checkbox', { name: 'PLA' })).not.toBeChecked();
    expect(block.getByRole('checkbox', { name: 'PETG' })).not.toBeChecked();
    await user.click(block.getByRole('checkbox', { name: 'ABS' }));
    expect(block.getByRole('checkbox', { name: 'ABS' })).toBeChecked();
    expect(block.getByRole('checkbox', { name: 'Any material' })).not.toBeChecked();
  });

  it('Copy to all parts sits on the first block whenever the order has more than one colour block', async () => {
    const user = userEvent.setup();
    renderAt('/orders/new', serve());
    await chooseProduct(user, 'Cat wand');
    const all = await blocks();
    expect(within(all[0] as HTMLElement).getByRole('button', { name: 'Copy to all parts' }));
    expect(
      within(all[1] as HTMLElement).queryByRole('button', { name: 'Copy to all parts' }),
    ).toBeNull();
    expect(
      within(all[2] as HTMLElement).queryByRole('button', { name: 'Copy to all parts' }),
    ).toBeNull();

    await user.click(screen.getByRole('radio', { name: 'Part' }));
    await user.click(await screen.findByRole('button', { name: /Part/ }));
    await user.click(await screen.findByRole('option', { name: 'Wand handle' }));
    await waitFor(async () => expect(await blocks()).toHaveLength(1));
    expect(screen.queryByRole('button', { name: 'Copy to all parts' })).toBeNull();

    await user.click(screen.getByRole('button', { name: /Part/ }));
    await user.click(await screen.findByRole('option', { name: 'Laser mouse' }));
    await waitFor(async () => expect(await blocks()).toHaveLength(2));
    expect(screen.getByRole('button', { name: 'Copy to all parts' })).toBeInTheDocument();
  });

  it('copying copies materials, mode, values and mixing', async () => {
    const user = userEvent.setup();
    renderAt('/orders/new', serve());
    await chooseProduct(user, 'Cat wand');
    const [first, second, third] = await blocks();
    const block = within(first as HTMLElement);
    await user.click(block.getByRole('checkbox', { name: 'PLA' }));
    await user.click(block.getByRole('checkbox', { name: 'PETG' }));
    await user.click(block.getByRole('button', { name: 'Add a colour' }));
    await user.click(await screen.findByRole('menuitem', { name: 'black' }));
    await user.click(block.getByRole('switch', { name: 'Allow mixing colours during a print' }));
    await user.click(block.getByRole('button', { name: 'Copy to all parts' }));
    for (const other of [second, third]) {
      const copy = within(other as HTMLElement);
      expect(copy.getByRole('checkbox', { name: 'PLA' })).toBeChecked();
      expect(copy.getByRole('checkbox', { name: 'PETG' })).toBeChecked();
      expect(copy.getByRole('radio', { name: 'Named colours' })).toBeChecked();
      expect(copy.getByRole('button', { name: 'Remove black' })).toBeInTheDocument();
      expect(
        copy.getByRole('switch', { name: 'Allow mixing colours during a print' }),
      ).toBeChecked();
    }
  });

  it('the named mode is the default in the picker', async () => {
    renderAt('/orders/new', serve());
    for (const block of await blocks()) {
      expect(within(block).getByRole('radio', { name: 'Named colours' })).toBeChecked();
    }
  });

  it('with exact filaments the material control is gone', async () => {
    const user = userEvent.setup();
    renderAt('/orders/new', serve());
    const [first] = await blocks();
    const block = within(first as HTMLElement);
    await user.click(block.getByRole('radio', { name: 'Exact filaments' }));
    expect(block.queryByRole('group', { name: 'Material' })).toBeNull();
    expect(block.getByText('With exact filaments the material is theirs.')).toBeInTheDocument();
  });

  it('ticking only PETG narrows the preview and adding PLA widens it', async () => {
    const user = userEvent.setup();
    renderAt('/orders/new', serve());
    const [first] = await blocks();
    const block = within(first as HTMLElement);
    await user.click(block.getByRole('button', { name: 'Add a colour' }));
    await user.click(await screen.findByRole('menuitem', { name: 'black' }));
    await user.click(block.getByRole('checkbox', { name: 'PETG' }));
    const accepts = await block.findByRole('region', { name: 'This rule accepts' });
    await within(accepts).findByText('Furball PETG Black');
    expect(accepts).not.toHaveTextContent('Furball PLA Black');
    await user.click(block.getByRole('checkbox', { name: 'PLA' }));
    await within(accepts).findByText('Furball PLA Black');
    expect(accepts).toHaveTextContent('Catnip PLA Matte Black');
    expect(accepts).toHaveTextContent('Furball PETG Black');
    expect(accepts).toHaveTextContent('3 filaments, 3 spools, 1,500 g on hand');
  });

  it('moving the deltaE value changes which blacks the preview keeps', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderAt('/orders/new', fetch);
    const [first] = await blocks();
    const block = within(first as HTMLElement);
    await user.click(block.getByRole('checkbox', { name: 'PLA' }));
    await user.click(block.getByRole('radio', { name: 'Close to a colour' }));
    await user.click(block.getByRole('button', { name: /^Colour/ }));
    const chooser = await screen.findByRole('dialog', { name: 'Colour' });
    await user.type(
      within(chooser).getByRole('textbox', { name: 'Colour code' }),
      '#000000{Enter}',
    );
    await user.keyboard('{Escape}');
    const accepts = await block.findByRole('region', { name: 'This rule accepts' });
    await within(accepts).findByText('Catnip PLA Matte Black');
    expect(accepts).not.toHaveTextContent('Catnip PLA Midnight');
    const slider = block.getByRole('slider', { name: 'How close' });
    expect(slider).toHaveValue('5');
    slider.focus();
    await user.keyboard('{ArrowRight}'.repeat(10));
    expect(slider).toHaveValue('15');
    await within(accepts).findByText('Catnip PLA Midnight');
    expect(accepts).not.toHaveTextContent('Furball PLA Charcoal');
    expect(previews(fetch).at(-1)?.body).toMatchObject({
      materials: ['PLA'],
      mode: 'hex',
      values: ['#000000'],
      deltaE: 15,
    });
    await user.click(block.getByRole('button', { name: 'Back to 5' }));
    await waitFor(() => expect(accepts).not.toHaveTextContent('Catnip PLA Midnight'));
  });

  it('close to a colour takes its colour from the farm’s swatches', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderAt('/orders/new', fetch);
    const [first] = await blocks();
    const block = within(first as HTMLElement);
    await user.click(block.getByRole('checkbox', { name: 'PLA' }));
    await user.click(block.getByRole('radio', { name: 'Close to a colour' }));
    await user.click(block.getByRole('button', { name: /^Colour/ }));
    const chooser = await screen.findByRole('dialog', { name: 'Colour' });
    const farm = within(chooser).getByRole('listbox', { name: 'This farm’s colours' });
    await user.click(within(farm).getByRole('option', { name: 'grey' }));
    expect(block.getByRole('button', { name: /^Colour/ })).toHaveTextContent('grey#888888');
    await waitFor(() =>
      expect(previews(fetch).at(-1)?.body).toMatchObject({ mode: 'hex', values: ['#888888'] }),
    );
  });

  it('the preview says when Spoolman is unavailable and when there is none', async () => {
    const user = userEvent.setup();
    const down = renderAt('/orders/new', serve({ spoolman: 'unavailable' }));
    let [first] = await blocks();
    await user.click(within(first as HTMLElement).getByRole('checkbox', { name: 'PLA' }));
    await user.click(within(first as HTMLElement).getByRole('radio', { name: 'Any filament' }));
    expect(
      await within(first as HTMLElement).findByText('Spoolman cannot be reached'),
    ).toBeInTheDocument();
    down.unmount();

    const none = renderAt('/orders/new', serve({ spoolman: 'unconfigured' }));
    [first] = await blocks();
    await user.click(within(first as HTMLElement).getByRole('checkbox', { name: 'PLA' }));
    await user.click(within(first as HTMLElement).getByRole('radio', { name: 'Any filament' }));
    expect(
      await within(first as HTMLElement).findByText('The farm has no Spoolman'),
    ).toBeInTheDocument();
    none.unmount();

    renderAt('/orders/new', serve({ spoolman: 'rejected' }));
    [first] = await blocks();
    await user.click(within(first as HTMLElement).getByRole('checkbox', { name: 'PLA' }));
    await user.click(within(first as HTMLElement).getByRole('radio', { name: 'Any filament' }));
    expect(
      await within(first as HTMLElement).findByText('Spoolman refused the farm’s login'),
    ).toBeInTheDocument();
  });

  it('a batch shows required, spare, have, running and remaining', async () => {
    renderAt(`/orders/${ORDER}`, serve());
    const batch = await screen.findByRole('table', { name: 'Batch 3' });
    expect(
      within(batch)
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual(['Part', 'Required', 'Spare', 'Have', 'Running', 'Remaining']);
    const clip = await within(batch).findByRole('row', { name: /Feather clip A/ });
    expect(
      within(clip)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual(['Feather clip A', '5', '1', '2', '0', '4']);
  });

  it('calls the Have column «Маємо» in Ukrainian', async () => {
    renderAt(`/orders/${ORDER}`, serve({ language: 'uk' }));
    const batch = await screen.findByRole('table', { name: 'Партія 3' });
    expect(within(batch).getByRole('columnheader', { name: 'Маємо' })).toBeInTheDocument();
  });

  it('the closing dialog preselects back to stock', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderAt(`/orders/${ORDER}`, fetch);
    await user.click(await screen.findByRole('button', { name: 'Close batch 2' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'Close batch 2: Cat wands for Purr Pet Shop',
    });
    expect(within(dialog).getByRole('radio', { name: /Back to stock/ })).toBeChecked();
    expect(within(dialog).getByRole('radio', { name: /In the box/ })).not.toBeChecked();
    await user.click(within(dialog).getByRole('button', { name: 'Close batch' }));
    await waitFor(() =>
      expect(writes(fetch)).toEqual([
        {
          method: 'POST',
          path: `/api/batches/${BATCH_2}/close`,
          body: { extras: { [CLIP_A]: 'stock', [CLIP_B]: 'stock' } },
        },
      ]),
    );
  });

  it('closing an open batch says what is missing', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderAt(`/orders/${ORDER}`, fetch);
    await user.click(await screen.findByRole('button', { name: 'Close batch 3 anyway…' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'Close batch 3: Cat wands for Purr Pet Shop',
    });
    expect(dialog).toHaveTextContent('This batch is not complete.');
    expect(dialog).toHaveTextContent('Still missing: Feather clip A ×3 and Feather clip B ×5.');
    expect(writes(fetch)).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'Close anyway' }));
    await waitFor(() =>
      expect(writes(fetch)).toEqual([
        { method: 'POST', path: `/api/batches/${BATCH_3}/close`, body: {} },
      ]),
    );
  });

  it('with stock off closing asks nothing about extras', async () => {
    const user = userEvent.setup();
    const fetch = serve({ stock: 'off' });
    renderAt(`/orders/${ORDER}`, fetch);
    await user.click(await screen.findByRole('button', { name: 'Close batch 2' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'Close batch 2: Cat wands for Purr Pet Shop',
    });
    expect(within(dialog).queryByRole('radio')).toBeNull();
    expect(dialog).toHaveTextContent('are not counted');
    await user.click(within(dialog).getByRole('button', { name: 'Close batch' }));
    await waitFor(() =>
      expect(writes(fetch)).toEqual([
        { method: 'POST', path: `/api/batches/${BATCH_2}/close`, body: {} },
      ]),
    );
  });
});
