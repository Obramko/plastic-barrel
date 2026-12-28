import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import type { Me } from '../../app/api.ts';
import { fakeFetch, me, PRODUCTION_VIEWS, printerProfile, TEST_NOW } from '../../test/fixtures.ts';

const clock = new FakeClock(TEST_NOW);

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const HANDLE = '00000000-0000-4000-8000-00000000a001';
const MOUSE = '00000000-0000-4000-8000-00000000a002';
const CLIP = '00000000-0000-4000-8000-00000000a003';
const WAND = '00000000-0000-4000-8000-00000000b001';
const CAT_PRINTER = printerProfile({
  id: '00000000-0000-4000-8000-0000000000e1',
  name: 'Cat printer 220',
});
const KITTEN = printerProfile({
  id: '00000000-0000-4000-8000-0000000000e2',
  name: 'Kitten mini 150',
});

const manager = me({
  username: 'tabby',
  permissions: [
    'printers.view',
    ...PRODUCTION_VIEWS,
    'catalog.manage',
    'filaments.map',
    'settings.manage',
    'presence.manage',
  ],
});
const viewer = me({ username: 'tom', permissions: ['printers.view', ...PRODUCTION_VIEWS] });

function parts() {
  return [
    {
      id: HANDLE,
      name: 'Wand handle',
      archived: false,
      imageId: null,
      mergedNames: [],
      roles: [{ id: 'r-handle', name: '', position: 0 }],
    },
    {
      id: MOUSE,
      name: 'Laser mouse',
      archived: false,
      imageId: null,
      mergedNames: [],
      roles: [
        { id: 'r-body', name: 'body', position: 0 },
        { id: 'r-ears', name: 'ears', position: 1 },
      ],
    },
    {
      id: CLIP,
      name: 'Feather clip A',
      archived: false,
      imageId: null,
      mergedNames: [],
      roles: [{ id: 'r-clip', name: '', position: 0 }],
    },
  ];
}

const products = [
  {
    id: WAND,
    name: 'Cat wand',
    customerId: null,
    archived: false,
    lines: [
      { partId: HANDLE, quantity: 1, margin: null },
      { partId: CLIP, quantity: 1, margin: { kind: 'percent', value: 10 } },
    ],
  },
];

function filament(id: string, name: string, material = 'PLA', namedColour: unknown = null) {
  return {
    id,
    name,
    vendor: name.split(' ')[0],
    material,
    colourHex: '111111',
    multiColourHexes: null,
    multiColourKind: null,
    namedColour,
  };
}

const FILAMENTS = [
  filament('1', 'Furball PLA Black'),
  filament('2', 'Furball PLA Charcoal'),
  filament('3', 'Catnip PLA Hot Pink'),
  filament('4', 'Furball PLA Teal'),
  {
    ...filament('5', 'Furball PETG Black', 'PETG'),
    effect: { id: 'e-glow', builtin: 'glow', name: null },
  },
];

interface Options {
  user?: Me;
  /** What `DELETE /api/parts/{id}` answers. */
  deletePart?: { status: number; body?: unknown };
  services?: unknown;
  customerId?: string;
  /** How many `PATCH /api/products/{id}` calls fail before one succeeds. */
  productPatchFailures?: number;
  /** What the farm proposes for profiles without links, until they have some. */
  /** The profiles without links that plates print with, until they have some. */
  unlinked?: Array<{ id: string; name: string; plates: number }>;
  linkSuggestions?: Array<{
    filamentProfileId: string;
    from: { id: string; name: string };
    filamentIds: string[];
  }>;
}

function serve({
  user = manager,
  deletePart,
  services,
  customerId,
  productPatchFailures = 0,
  linkSuggestions = [],
  unlinked = [],
}: Options = {}) {
  let patchFailures = productPatchFailures;
  let partList = parts();
  let productList = structuredClone(products).map((entry) => ({
    ...entry,
    customerId: customerId ?? entry.customerId,
  }));
  let profiles = [
    {
      id: 'fp1',
      name: 'Cat PLA Basic',
      printerProfileId: CAT_PRINTER.id,
      material: 'PLA',
      filamentIds: ['1'],
    },
    {
      id: 'fp2',
      name: 'Cat PETG Basic',
      printerProfileId: CAT_PRINTER.id,
      material: 'PETG',
      filamentIds: [],
    },
    {
      id: 'fp3',
      name: 'Cat PLA Basic',
      printerProfileId: KITTEN.id,
      material: 'PLA',
      filamentIds: [],
    },
  ];
  const settings = {
    farm: { language: 'en', timeZone: 'UTC', printBlocksFeature: 'on' },
    mine: {},
    effective: { language: 'en', timeZone: 'UTC', printBlocksFeature: 'on' },
  };
  return fakeFetch((method, path, body, query) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/settings') return { status: 200, body: settings };
    if (
      ['/api/notifications', '/api/printers', '/api/places', '/api/orders', '/api/plates'].includes(
        path,
      )
    ) {
      return { status: 200, body: [] };
    }
    if (path === '/api/parts' && method === 'GET') return { status: 200, body: partList };
    if (path === '/api/parts' && method === 'POST') {
      const created = {
        ...(partList[0] as (typeof partList)[number]),
        id: 'new-part',
        name: (body as { name: string }).name,
        roles: [{ id: 'r-new', name: '', position: 0 }],
      };
      partList = [...partList, created];
      return { status: 201, body: created };
    }
    const role = /^\/api\/parts\/([^/]+)\/roles(?:\/([^/]+))?$/.exec(path);
    if (role !== null) {
      const part = partList.find((candidate) => candidate.id === role[1]);
      if (part === undefined) return { status: 404 };
      const name = (body as { name: string }).name;
      if (method === 'PATCH') {
        part.roles = part.roles.map((entry) => (entry.id === role[2] ? { ...entry, name } : entry));
      } else if (method === 'POST') {
        if (part.roles.some((entry) => entry.name === '')) {
          return { status: 400, body: { error: 'unnamed', code: 'unnamed_role' } };
        }
        part.roles = [...part.roles, { id: `r-${name}`, name, position: part.roles.length }];
      }
      return { status: method === 'POST' ? 201 : 200, body: part };
    }
    const one = /^\/api\/parts\/([^/]+)$/.exec(path);
    if (one !== null && method === 'DELETE') return deletePart ?? { status: 204 };
    if (one !== null && method === 'PATCH') {
      partList = partList.map((part) =>
        part.id === one[1] ? { ...part, ...(body as object) } : part,
      );
      return { status: 200, body: partList.find((part) => part.id === one[1]) };
    }
    if (path === '/api/products' && method === 'GET') return { status: 200, body: productList };
    if (path === '/api/products' && method === 'POST') {
      const added = { id: 'new-product', archived: false, customerId: null, ...(body as object) };
      productList = [...productList, added as (typeof productList)[number]];
      return { status: 201, body: added };
    }
    const product = /^\/api\/products\/([^/]+)$/.exec(path);
    if (product !== null && method === 'PATCH') {
      if (patchFailures > 0) {
        patchFailures -= 1;
        return { status: 500, body: { error: 'Try again' } };
      }
      productList = productList.map((entry) =>
        entry.id === product[1] ? { ...entry, ...(body as object) } : entry,
      );
      return { status: 200, body: productList.find((entry) => entry.id === product[1]) };
    }
    if (path === '/api/customers') {
      return {
        status: 200,
        body:
          customerId === undefined
            ? []
            : [{ id: customerId, name: 'Whisker shop', archived: false }],
      };
    }
    if (path === '/api/printer-profiles') return { status: 200, body: [CAT_PRINTER, KITTEN] };
    if (path === '/api/named-colours' && method === 'POST') {
      return { status: 201, body: { id: 'nc-new', filamentIds: [], ...(body as object) } };
    }
    if (path === '/api/named-colours') return { status: 200, body: [] };
    if (path === '/api/filament-profiles') return { status: 200, body: profiles };
    if (path === '/api/filament-profiles/link-suggestions') {
      const unlinked = new Set(profiles.flatMap((p) => (p.filamentIds.length === 0 ? [p.id] : [])));
      return {
        status: 200,
        body: linkSuggestions.filter((entry) => unlinked.has(entry.filamentProfileId)),
      };
    }
    if (path === '/api/filament-profiles/unlinked') {
      const linked = new Set(profiles.flatMap((p) => (p.filamentIds.length > 0 ? [p.id] : [])));
      return { status: 200, body: unlinked.filter((entry) => !linked.has(entry.id)) };
    }
    const profile = /^\/api\/filament-profiles\/([^/]+)$/.exec(path);
    if (profile !== null && method === 'DELETE') {
      if (profile[1] === 'fp1') {
        return {
          status: 409,
          body: {
            error: 'Cat PLA Basic is used by 3 plate version(s)',
            code: 'filament_profile_in_use',
            usage: {
              plateVersions: 3,
              plates: [
                { id: 'pl1', name: 'Wand handles x4' },
                { id: 'pl2', name: 'Laser mouse bodies' },
              ],
            },
          },
        };
      }
      profiles = profiles.filter((entry) => entry.id !== profile[1]);
      return { status: 204 };
    }
    const link = /^\/api\/filament-profiles\/([^/]+)\/filaments$/.exec(path);
    if (link !== null && method === 'POST') {
      const ids = (body as { filamentIds: string[] }).filamentIds;
      profiles = profiles.map((entry) =>
        entry.id === link[1] ? { ...entry, filamentIds: [...entry.filamentIds, ...ids] } : entry,
      );
      return { status: 200, body: profiles.find((entry) => entry.id === link[1]) };
    }
    if (path === '/api/spoolman/filaments') {
      const material = query.get('material');
      const notLinkedTo = profiles.find((entry) => entry.id === query.get('notLinkedTo'));
      const filaments = FILAMENTS.filter(
        (entry) =>
          (material === null || entry.material === material) &&
          !(notLinkedTo?.filamentIds.includes(entry.id) ?? false) &&
          (query.get('colour') !== 'none' || entry.namedColour === null),
      );
      return {
        status: 200,
        body: { spoolman: 'available', total: FILAMENTS.length, filaments },
      };
    }
    if (path === '/api/external-services' && services !== undefined) {
      return { status: 200, body: services };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

function renderAt(path: string, fetch: typeof globalThis.fetch) {
  render(
    <App fetch={fetch} clock={clock} history={createMemoryHistory({ initialEntries: [path] })} />,
  );
}

describe('catalog screens', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('puts production in the menu: orders, queues, needs details, the catalog and the scheduler', async () => {
    renderAt('/parts', serve());
    const menu = await screen.findByRole('complementary', { name: 'Main menu' });
    const production = await within(menu).findByRole('navigation', { name: 'Production' });
    await waitFor(() =>
      expect(within(production).getByRole('link', { name: /^Needs details/ })).toBeInTheDocument(),
    );
    // The catalog is open on a catalog page; the scheduler stays folded.
    expect(within(production).getByRole('button', { name: 'Catalog' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(
      within(production)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual([
      'Orders',
      'Queues',
      'Needs details',
      'Rejects',
      'Parts',
      'Products',
      'Plates',
      'Filaments',
    ]);
    const scheduler = within(production).getByRole('button', { name: 'Scheduler' });
    expect(scheduler).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(scheduler);
    expect(within(production).getByRole('link', { name: 'Print blocks' })).toBeInTheDocument();
  });

  it('lists the same tree on the phone’s More page', async () => {
    renderAt('/more', serve());
    expect(await screen.findByRole('heading', { level: 1, name: 'Menu' })).toBeInTheDocument();
    const main = screen.getByRole('main');
    await waitFor(() =>
      expect(within(main).getByRole('link', { name: /^Needs details/ })).toBeInTheDocument(),
    );
    expect(
      within(main)
        .getAllByRole('link')
        .map((link) => link.getAttribute('href')),
    ).toEqual([
      // The calendar and the print schedule wait here on a phone, outside the bottom bar.
      '/calendar',
      '/print-schedule',
      '/orders',
      '/queues',
      '/needs-details',
      '/rejects',
      '/parts',
      '/products',
      '/plates',
      '/filaments',
      '/print-blocks',
      '/decision-log',
      // Printer condition sits under Printers and places, which this person may not open.
      '/condition',
      '/settings',
      // The user documentation, the last item of the side menu.
      '/docs/',
    ]);
    const bottom = screen.getAllByRole('navigation', { name: 'Sections' }).at(-1) as HTMLElement;
    expect(
      within(bottom)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Farm', 'More', 'Account']);
  });

  it('lists the parts with their colours', async () => {
    renderAt('/parts', serve());
    expect(await screen.findByRole('link', { name: /Wand handle/ })).toBeInTheDocument();
    // The two-colour part shows its colours in the list.
    const mouse = screen.getByRole('link', { name: /Laser mouse/ });
    expect(mouse).toHaveTextContent('body');
    expect(mouse).toHaveTextContent('ears');
  });

  it('write controls are hidden without catalog.manage', async () => {
    renderAt('/parts', serve({ user: viewer }));
    expect(await screen.findByRole('link', { name: /Wand handle/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add part' })).toBeNull();
    await userEvent.click(screen.getByRole('link', { name: /Wand handle/ }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Wand handle' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Print in several colours' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete part' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull();
  });

  it('a part with one colour shows no colour block and offers Print in several colours', async () => {
    renderAt(`/parts/${HANDLE}`, serve());
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Wand handle' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Colour' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Colours of the part' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Print in several colours' })).toBeInTheDocument();
  });

  it('a part with several colours lists them by name', async () => {
    renderAt(`/parts/${MOUSE}`, serve());
    const colours = await screen.findByRole('region', { name: 'Colours of the part' });
    expect(
      within(colours)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['body', 'ears']);
    expect(within(colours).getByRole('button', { name: 'Add a colour' })).toBeInTheDocument();
  });

  it('adding a second colour asks to name the first', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderAt(`/parts/${HANDLE}`, fetch);
    await user.click(await screen.findByRole('button', { name: 'Print in several colours' }));
    const dialog = await screen.findByRole('dialog', { name: /Print in several colours/ });
    expect(dialog).toHaveTextContent('Name it, then name the new one.');
    await user.type(within(dialog).getByRole('textbox', { name: /Existing colour/ }), 'handle');
    await user.type(within(dialog).getByRole('textbox', { name: /New colour/ }), 'grip');
    await user.click(within(dialog).getByRole('button', { name: 'Add colour' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const changes = fetch.calls.filter((call) => call.path.includes('/roles'));
    expect(changes.map((call) => [call.method, call.body])).toEqual([
      ['PATCH', { name: 'handle' }],
      ['POST', { name: 'grip' }],
    ]);
    const colours = await screen.findByRole('region', { name: 'Colours of the part' });
    expect(colours).toHaveTextContent('handle');
    expect(colours).toHaveTextContent('grip');
  });

  it('a deleted part in use offers archiving instead', async () => {
    const user = userEvent.setup();
    const fetch = serve({
      deletePart: { status: 409, body: { error: 'in use', code: 'part_in_use' } },
    });
    renderAt(`/parts/${MOUSE}`, fetch);
    await user.click(await screen.findByRole('button', { name: 'Delete part' }));
    let dialog = await screen.findByRole('dialog', { name: 'Delete part' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete part' }));
    dialog = await screen.findByRole('dialog', { name: 'The part is in use' });
    expect(dialog).toHaveTextContent('Archive it instead');
    await user.click(within(dialog).getByRole('button', { name: 'Archive' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PATCH',
        path: `/api/parts/${MOUSE}`,
        body: { archived: true },
      }),
    );
  });

  it('a part is renamed on its page', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderAt(`/parts/${HANDLE}`, fetch);
    const name = await screen.findByRole('textbox', { name: /^Name/ });
    await user.clear(name);
    await user.type(name, 'Long wand handle');
    await user.click(screen.getByRole('button', { name: 'Save name' }));
    await waitFor(() =>
      expect(fetch.calls.find((call) => call.method === 'PATCH')?.body).toEqual({
        name: 'Long wand handle',
      }),
    );
    expect(await screen.findByRole('heading', { name: 'Long wand handle' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Save name' })).not.toBeInTheDocument();
  });

  it('a product is added with only a name, without a customer', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderAt('/products', fetch);
    await user.click(await screen.findByRole('button', { name: 'Add product' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: /Name/ }), 'Laser mouse');
    await user.click(within(dialog).getByRole('button', { name: 'Add product' }));
    await waitFor(() =>
      expect(fetch.calls.find((call) => call.method === 'POST')?.body).toEqual({
        name: 'Laser mouse',
        customerId: null,
        lines: [],
      }),
    );
  });

  async function createProduct(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByRole('button', { name: 'Add product' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: /Name/ }), 'Laser mouse');
    await user.click(within(dialog).getByRole('button', { name: 'Add product' }));
    return screen.findByRole('heading', { level: 1, name: 'Laser mouse' });
  }

  it('a new product opens on its page with the two first steps', async () => {
    const user = userEvent.setup();
    renderAt('/products', serve());
    expect(await createProduct(user)).toBeVisible();
    expect(screen.getByText('No parts in this product yet.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Add a part' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Create a part' })).toBeVisible();
    expect(screen.queryByText('Saved.')).not.toBeInTheDocument();
  });

  it('Create a part makes a new part and puts it in the product', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderAt('/products', fetch);
    await createProduct(user);
    await user.click(screen.getByRole('button', { name: 'Create a part' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: /Name/ }), 'Pom-pom');
    await user.click(within(dialog).getByRole('button', { name: 'Create part' }));
    await waitFor(() =>
      expect(fetch.calls.find((call) => call.method === 'PATCH')?.body).toEqual({
        lines: [{ partId: 'new-part', quantity: 1, margin: null }],
      }),
    );
    expect(
      fetch.calls.find((call) => call.method === 'POST' && call.path === '/api/parts')?.body,
    ).toEqual({ name: 'Pom-pom' });
    expect((await screen.findAllByRole('cell', { name: /Pom-pom/ }))[0]).toBeVisible();
    expect(screen.queryByText('Saved.')).not.toBeInTheDocument();
  });

  it('trying again after the line failed does not make a second part', async () => {
    const user = userEvent.setup();
    const fetch = serve({ productPatchFailures: 1 });
    renderAt('/products', fetch);
    await createProduct(user);
    await user.click(screen.getByRole('button', { name: 'Create a part' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: /Name/ }), 'Pom-pom');
    await user.click(within(dialog).getByRole('button', { name: 'Create part' }));
    expect(await within(dialog).findByRole('alert')).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Create part' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(
      fetch.calls.filter((call) => call.method === 'POST' && call.path === '/api/parts'),
    ).toHaveLength(1);
  });

  it('Add a part puts a part the farm has in the product, with its count', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderAt('/products', fetch);
    await createProduct(user);
    await user.click(screen.getByRole('button', { name: 'Add a part' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /Part/ }));
    const list = await screen.findByRole('listbox');
    await user.click(
      within(within(list).getByRole('group', { name: 'Cat wand' })).getByRole('option', {
        name: 'Wand handle',
      }),
    );
    const count = within(dialog).getByRole('textbox', { name: 'Per kit' });
    await user.clear(count);
    await user.type(count, '2');
    await user.click(within(dialog).getByRole('button', { name: 'Add' }));
    await waitFor(() =>
      expect(fetch.calls.find((call) => call.method === 'PATCH')?.body).toEqual({
        lines: [{ partId: HANDLE, quantity: 2, margin: null }],
      }),
    );
    expect((await screen.findAllByRole('cell', { name: /Wand handle/ }))[0]).toBeVisible();
  });

  it('the parts a product may still take are listed under the products they are in', async () => {
    const user = userEvent.setup();
    renderAt(`/products/${WAND}`, serve());
    await user.click(await screen.findByRole('button', { name: 'Remove line: Wand handle' }));
    await user.click(screen.getByRole('button', { name: /Add a part/ }));
    const group = within(await screen.findByRole('listbox')).getByRole('group', {
      name: 'Cat wand',
    });
    await user.click(within(group).getByRole('option', { name: 'Wand handle' }));
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByRole('button', { name: 'Remove line: Wand handle' })).toBeVisible();
  });

  it('removing every line without saving keeps the editor, not the first steps', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderAt(`/products/${WAND}`, fetch);
    await user.click(await screen.findByRole('button', { name: 'Remove line: Wand handle' }));
    await user.click(screen.getByRole('button', { name: 'Remove line: Feather clip A' }));
    expect(screen.queryByRole('button', { name: 'Create a part' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save product' })).toBeEnabled();
    expect(fetch.calls.some((call) => call.method === 'PATCH')).toBe(false);
  });

  it('a product’s customer can be taken away, and the field is not required', async () => {
    const user = userEvent.setup();
    const fetch = serve({ customerId: '00000000-0000-4000-8000-0000000000c1' });
    renderAt(`/products/${WAND}`, fetch);
    const customer = await screen.findByRole('button', { name: /Customer/ });
    await waitFor(() => expect(customer).toHaveTextContent('Whisker shop'));
    expect(screen.queryByText('Customer')?.parentElement).not.toHaveTextContent('*');
    await user.click(customer);
    await user.click(await screen.findByRole('option', { name: 'No customer' }));
    await user.click(screen.getByRole('button', { name: 'Save product' }));
    await waitFor(() =>
      expect(fetch.calls.find((call) => call.method === 'PATCH')?.body).toMatchObject({
        customerId: null,
      }),
    );
  });

  it('a margin is a percentage or a count per line', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderAt(`/products/${WAND}`, fetch);
    const handle = await screen.findByRole('radiogroup', { name: 'Margin: Wand handle' });
    expect(within(handle).getByRole('radio', { name: 'None' })).toBeChecked();
    const clip = screen.getByRole('radiogroup', { name: 'Margin: Feather clip A' });
    expect(within(clip).getByRole('radio', { name: '%' })).toBeChecked();
    expect(
      screen.getByRole('spinbutton', { name: 'Margin in percent: Feather clip A' }),
    ).toHaveValue(10);
    await user.click(within(handle).getByRole('radio', { name: 'parts' }));
    const count = screen.getByRole('spinbutton', { name: 'Margin in parts: Wand handle' });
    await user.clear(count);
    await user.type(count, '2');
    await user.click(screen.getByRole('button', { name: 'Save product' }));
    await waitFor(() =>
      expect(fetch.calls.find((call) => call.method === 'PATCH')?.body).toMatchObject({
        lines: [
          { partId: HANDLE, quantity: 1, margin: { kind: 'count', value: 2 } },
          { partId: CLIP, quantity: 1, margin: { kind: 'percent', value: 10 } },
        ],
      }),
    );
  });

  it('the example order computes the last column', async () => {
    const user = userEvent.setup();
    renderAt(`/products/${WAND}`, serve());
    const table = await screen.findByRole('table');
    const lastColumn = () =>
      within(table)
        .getAllByRole('row')
        .slice(1)
        .map((row) => row.querySelectorAll('td')[3]?.textContent);
    expect(lastColumn()).toEqual(['10 + 0', '10 + 1']);
    const example = screen.getByRole('spinbutton', { name: 'Example order' });
    await user.clear(example);
    await user.type(example, '25');
    // 10 % of 25 parts rounds up to 3.
    expect(lastColumn()).toEqual(['25 + 0', '25 + 3']);
  });

  it('a Spoolman filament shows its maker and material beside its name', async () => {
    renderAt('/filaments?section=profiles', serve());
    await screen.findByRole('heading', { name: 'Cat PETG Basic' });
    const chip = (await screen.findAllByText('Furball PLA Black'))[0]?.parentElement;
    expect(chip).toHaveTextContent('Furball · PLA');
  });

  it('a named colour takes its colour from a swatch, the farm’s own colours first', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderAt('/filaments?section=colours', fetch);
    await user.click(await screen.findByRole('button', { name: 'Add a colour' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a colour' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'mustard');
    await user.click(within(dialog).getByRole('button', { name: /^Colour/ }));
    const chooser = await screen.findByRole('dialog', { name: 'Colour' });
    const [farm, basic] = within(chooser).getAllByRole('listbox');
    // Five Spoolman filaments share one colour: it is offered once, before the basic set.
    expect(farm).toHaveAccessibleName('This farm’s colours');
    expect(within(farm as HTMLElement).getAllByRole('option')).toHaveLength(1);
    expect(basic).toHaveAccessibleName('Basic colours');
    await user.click(within(basic as HTMLElement).getByRole('option', { name: 'yellow' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add a colour' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: '/api/named-colours',
        body: { name: 'mustard', hex: '#fdd835', otherNames: [] },
      }),
    );
  });

  it('the profile list filters by printer profile', async () => {
    const user = userEvent.setup();
    renderAt('/filaments?section=profiles', serve());
    await screen.findByRole('heading', { name: 'Cat PETG Basic' });
    expect(screen.getAllByRole('heading', { level: 2, name: 'Cat PLA Basic' })).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: /Printer profile/ }));
    await user.click(await screen.findByRole('option', { name: 'Kitten mini 150' }));
    expect(screen.getAllByRole('heading', { level: 2, name: 'Cat PLA Basic' })).toHaveLength(1);
    expect(screen.queryByRole('heading', { name: 'Cat PETG Basic' })).toBeNull();
    const card = screen.getByRole('article');
    expect(card).toHaveTextContent('Kitten mini 150');
    expect(card).toHaveTextContent('No links yet');
  });

  it('linking three filaments sends one request', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderAt('/filaments?section=profiles', fetch);
    await screen.findByRole('heading', { name: 'Cat PETG Basic' });
    const [first] = screen.getAllByRole('article');
    await user.click(within(first as HTMLElement).getByRole('button', { name: 'Link filaments' }));
    const dialog = await screen.findByRole('dialog', { name: 'Link filaments to Cat PLA Basic' });
    // The material starts as the profile's, and the linked filament is left out.
    const list = await within(dialog).findByRole('list', { name: 'Filaments' });
    expect(
      within(list)
        .getAllByRole('checkbox')
        .map((box) => box.closest('label')?.textContent),
    ).toEqual([
      expect.stringContaining('Furball PLA Charcoal'),
      expect.stringContaining('Catnip PLA Hot Pink'),
      expect.stringContaining('Furball PLA Teal'),
    ]);
    for (const box of within(list).getAllByRole('checkbox')) await user.click(box);
    expect(dialog).toHaveTextContent('3 selected');
    await user.click(within(dialog).getByRole('button', { name: 'Link 3 filaments' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const links = fetch.calls.filter((call) => call.method === 'POST');
    expect(links).toEqual([
      {
        method: 'POST',
        path: '/api/filament-profiles/fp1/filaments',
        body: { filamentIds: ['2', '3', '4'] },
      },
    ]);
  });

  it('links the filaments of the closest earlier profile with one press', async () => {
    const user = userEvent.setup();
    const fetch = serve({
      linkSuggestions: [
        {
          filamentProfileId: 'fp2',
          from: { id: 'fp0', name: 'Cat PETG Basic 18 September' },
          filamentIds: ['5', '77'],
        },
      ],
    });
    renderAt('/filaments?section=profiles', fetch);
    const question = await screen.findByText('The same filaments as Cat PETG Basic 18 September?');
    const card = within(question.closest('article') as HTMLElement);
    expect(card.getByText('Furball PETG Black')).toBeInTheDocument();
    expect(card.getByText('Furball · PETG · Glow')).toBeInTheDocument();
    // One that Spoolman did not list this time still shows, by its number.
    expect(card.getByText('Filament 77')).toBeInTheDocument();
    await user.click(card.getByRole('button', { name: 'Link these 2 filaments' }));
    await waitFor(() => expect(screen.queryByText(/The same filaments as/)).toBeNull());
    expect(fetch.calls.filter((call) => call.method === 'POST')).toEqual([
      {
        method: 'POST',
        path: '/api/filament-profiles/fp2/filaments',
        body: { filamentIds: ['5', '77'] },
      },
    ]);
  });

  describe('a filament profile without links that plates print with', () => {
    /** The page's own section list, not the menu, which has "Sections" too. */
    const sectionList = () => {
      const button = screen.getByRole('button', { name: /^Filament profiles/ });
      return button.closest('nav') as HTMLElement;
    };
    const unlinked = [{ id: 'fp3', name: 'Cat PLA Basic', plates: 2 }];

    it('is named on the page’s other sections, with the way to it', async () => {
      const user = userEvent.setup();
      renderAt('/filaments', serve({ unlinked }));
      const notice = await screen.findByText(
        'The farm does not know which filaments suit the profile “Cat PLA Basic”. Plates sliced with it wait for a person.',
      );
      const sections = sectionList();
      expect(
        within(sections).getByRole('button', {
          name: 'Filament profiles, 1 filament profile without filaments',
        }),
      ).toBeVisible();
      await user.click(screen.getByRole('button', { name: 'Link filaments' }));
      await screen.findByRole('heading', { name: 'Cat PETG Basic' });
      expect(notice).not.toBeInTheDocument();
    });

    it('comes first in the list and says what waits; one no plate uses says so', async () => {
      const user = userEvent.setup();
      renderAt(
        '/filaments?section=profiles',
        serve({
          unlinked,
          linkSuggestions: [
            { filamentProfileId: 'fp3', from: { id: 'fp1', name: 'Tabby' }, filamentIds: ['1'] },
          ],
        }),
      );
      const text = await screen.findByText(/2 plates use it and wait for a person/);
      const cards = screen.getAllByRole('article');
      expect(cards[0]).toContainElement(text);
      expect(
        screen.getByRole('heading', { name: 'Cat PETG Basic' }).closest('article'),
      ).toHaveTextContent('No plate prints with it now.');
      await user.click(
        within(cards[0] as HTMLElement).getByRole('button', { name: 'Link this filament' }),
      );
      await waitFor(() =>
        expect(screen.queryByText(/plates use it and wait for a person/)).toBeNull(),
      );
      const sections = sectionList();
      expect(within(sections).getByRole('button', { name: 'Filament profiles' })).toBeVisible();
    });

    it('is no news for a person who may not link filaments', async () => {
      const fetch = serve({
        unlinked,
        user: me({ permissions: ['printers.view', ...PRODUCTION_VIEWS] }),
      });
      renderAt('/filaments', fetch);
      const sections = await waitFor(sectionList);
      expect(within(sections).getByRole('button', { name: 'Filament profiles' })).toBeVisible();
      expect(screen.queryByText(/The farm does not know/)).toBeNull();
      expect(fetch.calls.map((call) => call.path)).not.toContain('/api/filament-profiles/unlinked');
    });
  });

  it('deleting a profile asks first, and a used one says which plates use it', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderAt('/filaments?section=profiles', fetch);
    await screen.findByRole('heading', { name: 'Cat PETG Basic' });

    const [used, spare] = screen.getAllByRole('article');
    await user.click(
      within(used as HTMLElement).getByRole('button', { name: 'Delete Cat PLA Basic' }),
    );
    let dialog = await screen.findByRole('dialog', { name: 'Delete Cat PLA Basic?' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete profile' }));
    const refused = await within(dialog).findByRole('alert');
    expect(refused).toHaveTextContent('3 plate versions');
    expect(refused).toHaveTextContent('Wand handles x4');
    expect(refused).toHaveTextContent('Laser mouse bodies');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    await user.click(
      within(spare as HTMLElement).getByRole('button', { name: 'Delete Cat PETG Basic' }),
    );
    dialog = await screen.findByRole('dialog', { name: 'Delete Cat PETG Basic?' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete profile' }));
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Cat PETG Basic' })).toBeNull(),
    );
    expect(fetch.calls.filter((call) => call.method === 'DELETE').map((call) => call.path)).toEqual(
      ['/api/filament-profiles/fp1', '/api/filament-profiles/fp2'],
    );
  });

  it('deleting a profile needs catalog.manage', async () => {
    renderAt(
      '/filaments?section=profiles',
      serve({ user: me({ permissions: ['printers.view', ...PRODUCTION_VIEWS, 'filaments.map'] }) }),
    );
    await screen.findByRole('heading', { name: 'Cat PETG Basic' });
    expect(screen.queryByRole('button', { name: /^Delete / })).toBeNull();
  });

  it('linking a filament needs filaments.map', async () => {
    renderAt(
      '/filaments?section=profiles',
      serve({
        user: me({ permissions: ['printers.view', ...PRODUCTION_VIEWS, 'catalog.manage'] }),
      }),
    );
    await screen.findByRole('heading', { name: 'Cat PETG Basic' });
    expect(screen.queryByRole('button', { name: 'Link filaments' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Unlink/ })).toBeNull();
    // Creating a profile is catalog.manage, which this user has.
    expect(screen.getByRole('button', { name: 'Add a profile' })).toBeInTheDocument();
  });

  it('no screen says role', async () => {
    const pages = [
      '/parts',
      `/parts/${HANDLE}`,
      `/parts/${MOUSE}`,
      '/products',
      `/products/${WAND}`,
      '/filaments',
      '/filaments?section=profiles',
    ];
    for (const page of pages) {
      const { unmount } = render(
        <App
          fetch={serve()}
          clock={clock}
          history={createMemoryHistory({ initialEntries: [page] })}
        />,
      );
      await screen.findByRole('heading', { level: 1 });
      await waitFor(() => expect(document.body.textContent).not.toMatch(/Loading/));
      expect(document.body.textContent).not.toMatch(/\brole/i);
      unmount();
    }
  });
});
