import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
const BLACK = '00000000-0000-4000-8000-00000000e001';
const GREY = '00000000-0000-4000-8000-00000000e002';
const ORDER = '00000000-0000-4000-8000-00000000f001';
const CAFE = '00000000-0000-4000-8000-00000000c002';

const manager = me({
  username: 'tabby',
  permissions: ['printers.view', ...PRODUCTION_VIEWS, 'orders.manage'],
});

const MATTE = '00000000-0000-4000-8000-00000000d001';
const GLOW = '00000000-0000-4000-8000-00000000d002';

/** The farm's effects: filament 2 is matte, 3 glows and no filament is silk. */
const effects = [
  effect(MATTE, 'matte', ['2']),
  effect(GLOW, 'glow', ['3']),
  effect('00000000-0000-4000-8000-00000000d003', 'silk', []),
];

function effect(id: string, builtin: string, filamentIds: string[]) {
  return { id, builtin, name: null, otherNames: [], filamentIds };
}

const cataloguer = me({
  username: 'tabby',
  permissions: ['printers.view', ...PRODUCTION_VIEWS, 'orders.manage', 'catalog.manage'],
});

const viewer = me({ username: 'socks', permissions: ['printers.view', ...PRODUCTION_VIEWS] });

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
const filaments: Array<{
  id: string;
  name: string;
  material: string;
  named: string | null;
  distance: number;
  /** What Spoolman counts on its spool, where the farm corrects it. */
  spoolmanG?: number;
}> = [
  { id: '1', name: 'Furball PLA Black', material: 'PLA', named: BLACK, distance: 1.6 },
  { id: '2', name: 'Catnip PLA Matte Black', material: 'PLA', named: BLACK, distance: 4 },
  { id: '3', name: 'Catnip PLA Midnight', material: 'PLA', named: null, distance: 14.1 },
  { id: '4', name: 'Furball PLA Charcoal', material: 'PLA', named: GREY, distance: 15.8 },
  {
    id: '5',
    name: 'Furball PETG Black',
    material: 'PETG',
    named: BLACK,
    distance: 2,
    spoolmanG: 530,
  },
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
    spools: [
      {
        id: `s${filament.id}`,
        remainingG: 500,
        spoolmanG: filament.spoolmanG ?? 500,
        correction:
          filament.spoolmanG === undefined
            ? null
            : { printerId: null, printerName: null, share: null },
      },
    ],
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

function order(overrides: object = {}, ruleEffects: string[] | null = null) {
  return {
    id: ORDER,
    name: 'Cat wands for Purr Pet Shop',
    deadline: '2026-11-20T21:59:00.000Z',
    earlier: [],
    dates: [
      {
        deadline: '2026-11-20T21:59:00.000Z',
        quantity: 20,
        made: 8,
        covered: false,
        left: { [HANDLE]: 10, [CLIP_A]: 10, [CLIP_B]: 16 },
      },
    ],
    customerId: SHOP,
    target: { kind: 'product', productId: WAND, kits: 20 },
    state: 'active',
    parts: [
      {
        partId: HANDLE,
        margin: null,
        rules: [
          {
            roleId: 'r-handle',
            materials: ['PLA'],
            mode: 'named',
            values: [BLACK],
            effects: ruleEffects,
          },
        ],
      },
    ],
    createdAt: '2026-10-20T10:00:00.000Z',
    needs: [need(HANDLE, 0, 10), need(CLIP_A, 2, 12), need(CLIP_B, 4, 8)],
    demand: { [HANDLE]: 10, [CLIP_A]: 10, [CLIP_B]: 16 },
    ...overrides,
  };
}

function need(partId: string, margin: number, made: number) {
  return {
    partId,
    required: 20,
    margin,
    made,
    printing: 0,
    left: Math.max(0, 20 + margin - made),
    queues: [],
  };
}

interface Options {
  user?: Me;
  language?: 'en' | 'uk';
  spoolman?: 'available' | 'unavailable' | 'unconfigured' | 'rejected';
  /** What `GET /api/orders/forecast` answers. */
  forecast?: Array<{
    orderId: string;
    at: string | null;
    late: boolean;
    noEnd?: 'horizon' | 'caps' | 'unknown';
    dates: Array<{
      deadline: string | null;
      at: string | null;
      noEnd?: 'horizon' | 'caps' | 'unknown';
      late: boolean;
    }>;
  }>;
  /** What the order differs in from Cat wands for Purr Pet Shop. */
  change?: object;
  /** What `GET /api/filament-effects` answers; none of the filaments has an effect by default. */
  farmEffects?: ReturnType<typeof effect>[];
  /** The effects the order's rule asks for. */
  ruleEffects?: string[] | null;
  /** Whether the farm deleted the colour the order's rule names. */
  colourDeleted?: boolean;
}

function serve(options: Options = {}) {
  const { user = manager, language = 'en', spoolman = 'available', forecast = [] } = options;
  const farmEffects =
    options.farmEffects ?? effects.map((one) => ({ ...one, filamentIds: [] as string[] }));
  const shown = order(options.change, options.ruleEffects);
  const settings = {
    farm: { language, timeZone: 'UTC', colourMatchDeltaE: 5 },
    mine: {},
    effective: { language, timeZone: 'UTC', colourMatchDeltaE: 5 },
  };
  return fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/settings') return { status: 200, body: settings };
    if (['/api/notifications', '/api/printers', '/api/places'].includes(path)) {
      return { status: 200, body: [] };
    }
    if (path === '/api/parts') return { status: 200, body: parts };
    if (path === '/api/products') return { status: 200, body: products };
    if (path === '/api/customers' && method === 'POST') {
      const { name } = body as { name: string };
      return { status: 201, body: { id: CAFE, name, archived: false } };
    }
    if (path === '/api/customers') {
      return { status: 200, body: [{ id: SHOP, name: 'Purr Pet Shop', archived: false }] };
    }
    if (path === '/api/queues') {
      return { status: 200, body: [] };
    }
    if (path === '/api/named-colours') {
      return {
        status: 200,
        body: [
          {
            id: BLACK,
            name: 'black',
            hex: '111111',
            filamentIds: ['1', '2', '5'],
            deleted: options.colourDeleted ?? false,
          },
          { id: GREY, name: 'grey', hex: '888888', filamentIds: ['4'] },
        ],
      };
    }
    if (path === '/api/filament-effects') return { status: 200, body: farmEffects };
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
    if (path === '/api/orders/forecast') return { status: 200, body: forecast };
    if (path === '/api/orders' && method === 'GET') return { status: 200, body: [shown] };
    if (path === '/api/orders' && method === 'POST') return { status: 201, body: order() };
    if (path === `/api/orders/${ORDER}`) return { status: 200, body: shown };
    if (path === `/api/orders/${ORDER}/settings`) return { status: 200, body: {} };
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

  it('lists orders with their target, made kits and deadline', async () => {
    renderAt('/orders', serve());
    // The first page of a file loads its lazy route, which takes a while on a busy machine.
    const link = await screen.findByRole(
      'link',
      { name: /Cat wands for Purr Pet Shop/ },
      { timeout: 5000 },
    );
    const row = link.closest('tr');
    expect(row).toHaveTextContent('Cat wand ×20');
    // The least made part, Feather clip B, covers 8 kits.
    expect(row).toHaveTextContent('8 of 20');
    // The app's English formats dates the US way.
    expect(row).toHaveTextContent('Nov 20');
    expect(screen.getByRole('link', { name: 'New order' })).toBeInTheDocument();
  });

  it('an order the forecast ends after its deadline is marked late in the list', async () => {
    const forecast = [{ orderId: ORDER, at: '2026-11-23T15:00:00.000Z', late: true, dates: [] }];
    renderAt('/orders', serve({ forecast }));
    const link = await screen.findByRole(
      'link',
      { name: /Cat wands for Purr Pet Shop/ },
      { timeout: 5000 },
    );
    const row = link.closest('tr') as HTMLElement;
    expect(await within(row).findByText('Late: the forecast ends it Nov 23')).toBeInTheDocument();
  });

  it('an order on time has no mark; one the forecast does not finish says so', async () => {
    const { unmount } = renderAt(
      `/orders/${ORDER}`,
      serve({
        forecast: [{ orderId: ORDER, at: '2026-11-19T15:00:00.000Z', late: false, dates: [] }],
      }),
    );
    await screen.findByRole('table', { name: 'Parts' });
    expect(screen.queryByText(/^Late/)).not.toBeInTheDocument();
    unmount();
    renderAt(
      `/orders/${ORDER}`,
      serve({
        forecast: [{ orderId: ORDER, at: null, noEnd: 'horizon', late: true, dates: [] }],
      }),
    );
    expect(await screen.findByText('Late: not done within four weeks')).toBeInTheDocument();
  });

  const DEC_28 = '2026-12-28T21:59:00.000Z';
  const JAN_31 = '2027-01-31T21:59:00.000Z';

  /** 1000 wands, 100 of them by 28 December: 200 handles and 40 clips are made, 24 clips print. */
  function byDates(change: object = {}) {
    return {
      target: { kind: 'product', productId: WAND, kits: 1000 },
      deadline: JAN_31,
      earlier: [{ deadline: DEC_28, quantity: 100 }],
      dates: [
        {
          deadline: DEC_28,
          quantity: 100,
          made: 40,
          covered: false,
          left: { [HANDLE]: 0, [CLIP_A]: 36 },
        },
        {
          deadline: JAN_31,
          quantity: 900,
          made: 0,
          covered: false,
          left: { [HANDLE]: 800, [CLIP_A]: 936 },
        },
      ],
      needs: [
        { ...need(HANDLE, 0, 200), required: 1000, left: 800 },
        { ...need(CLIP_A, 0, 40), required: 1000, printing: 24, left: 936 },
      ],
      ...change,
    };
  }

  const LATE_FIRST = {
    orderId: ORDER,
    at: '2027-01-24T12:00:00.000Z',
    late: true,
    dates: [
      { deadline: DEC_28, at: '2026-12-29T12:00:00.000Z', late: true },
      { deadline: JAN_31, at: '2027-01-24T12:00:00.000Z', late: false },
    ],
  };

  it('an order with one date has no views to switch', async () => {
    renderAt(`/orders/${ORDER}`, serve());
    await screen.findByRole('table', { name: 'Parts' });
    expect(screen.queryByRole('radiogroup', { name: 'View' })).toBeNull();
  });

  it('an order with several dates opens in short, with the late date named', async () => {
    renderAt(`/orders/${ORDER}`, serve({ change: byDates(), forecast: [LATE_FIRST] }));
    expect(await screen.findByRole('radio', { name: 'In short' })).toBeChecked();
    expect(screen.getByText('40 of 1000 kits made')).toBeInTheDocument();
    expect(screen.getByText('Deadline Dec 28')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Dates' })).toBeNull();
    expect(
      await screen.findByText('Dec 28 will be late: the forecast ends it Dec 29'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: /Missing/ })).toBeNull();
  });

  it('by dates each has its progress and forecast, the parts what the nearest one lacks, and the choice stays', async () => {
    const user = userEvent.setup();
    const { unmount } = renderAt(
      `/orders/${ORDER}`,
      serve({ change: byDates(), forecast: [LATE_FIRST] }),
    );
    await user.click(await screen.findByRole('radio', { name: 'By dates' }));
    const check = async () => {
      const list = within(await screen.findByRole('region', { name: 'Dates' }));
      const [first, second] = list.getAllByRole('listitem');
      expect(first).toHaveTextContent('December 28');
      expect(first).toHaveTextContent('40 of 100');
      expect(await list.findByText('Late: the forecast ends it Dec 29')).toBeInTheDocument();
      expect(second).toHaveTextContent('January 31');
      expect(second).toHaveTextContent('0 of 900');
      expect(second).toHaveTextContent('On time: the forecast ends it Jan 24');
      const table = screen.getByRole('table', { name: 'Parts' });
      const column = within(table)
        .getAllByRole('columnheader')
        .findIndex((cell) => cell.textContent === 'Missing for Dec 28');
      expect(column).toBeGreaterThan(0);
      const missing = (part: RegExp) =>
        within(within(table).getByRole('row', { name: part })).getAllByRole('cell')[column];
      expect(missing(/Wand handle/)).toHaveTextContent(/^0$/);
      expect(missing(/Feather clip A/)).toHaveTextContent(/^36$/);
    };
    await check();
    unmount();
    renderAt(`/orders/${ORDER}`, serve({ change: byDates(), forecast: [LATE_FIRST] }));
    await check();
  });

  it.each([
    ['caps', 'the queues print fewer than it needs'],
    ['unknown', 'the end is not known'],
  ] as const)('a late order without an end says why: %s', async (noEnd, why) => {
    const none = { at: null, noEnd, late: true };
    const { unmount } = renderAt(
      `/orders/${ORDER}`,
      serve({ forecast: [{ orderId: ORDER, ...none, dates: [] }] }),
    );
    expect(await screen.findByText(`Late: ${why}`)).toBeInTheDocument();
    unmount();
    const forecast = [{ orderId: ORDER, ...none, dates: [{ deadline: DEC_28, ...none }] }];
    const user = userEvent.setup();
    renderAt(`/orders/${ORDER}`, serve({ change: byDates(), forecast }));
    await user.click(await screen.findByRole('radio', { name: 'In short' }));
    expect(await screen.findByText(`Dec 28 will be late: ${why}`)).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: 'By dates' }));
    const list = within(await screen.findByRole('region', { name: 'Dates' }));
    expect(list.getByText(`Late: ${why}`)).toBeInTheDocument();
  });

  it('an open rest the caps of the queues stop short of says so without a late mark', async () => {
    const dates = [{ deadline: null, at: null, noEnd: 'caps' as const, late: false }];
    const [first, second] = byDates().dates;
    const rest = { deadline: null, dates: [first, { ...second, deadline: null }] };
    const forecast = [{ orderId: ORDER, at: null, noEnd: 'caps' as const, late: false, dates }];
    renderAt(`/orders/${ORDER}`, serve({ change: byDates(rest), forecast }));
    await userEvent.setup().click(await screen.findByRole('radio', { name: 'By dates' }));
    const list = within(await screen.findByRole('region', { name: 'Dates' }));
    expect(list.getByText('The queues print fewer than it needs')).toBeInTheDocument();
  });

  it('the list shows the nearest date and a plus that names the later ones', async () => {
    renderAt('/orders', serve({ change: byDates(), forecast: [LATE_FIRST] }));
    const link = await screen.findByRole(
      'link',
      { name: /Cat wands for Purr Pet Shop/ },
      { timeout: 5000 },
    );
    const row = within(link.closest('tr') as HTMLElement);
    expect(row.getByText('Dec 28')).toBeInTheDocument();
    const plus = row.getByRole('button', { name: 'Later: 900 by Jan 31' });
    await userEvent.setup().pointer({ keys: '[TouchA]', target: plus });
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Later: 900 by Jan 31');
    expect(
      await row.findByText('Dec 28 will be late: the forecast ends it Dec 29'),
    ).toBeInTheDocument();
  });

  it.each([
    ['the date after it', JAN_31, 'Jan 31'],
    ['a dash for an open rest', null, '—'],
  ])('once the first date is covered the list shows %s, without a plus', async (_, last, shown) => {
    const [first, second] = byDates().dates;
    const dates = [
      { ...first, made: 100, covered: true },
      { ...second, deadline: last },
    ];
    renderAt('/orders', serve({ change: byDates({ deadline: last, dates }) }));
    const link = await screen.findByRole(
      'link',
      { name: /Cat wands for Purr Pet Shop/ },
      { timeout: 5000 },
    );
    const row = within(link.closest('tr') as HTMLElement);
    expect(row.getByText(shown)).toBeInTheDocument();
    expect(row.queryByRole('button', { name: /Later/ })).toBeNull();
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

  /** The new order form with its name and rules filled, so only the dates decide whether it saves. */
  async function wandForm(user: ReturnType<typeof userEvent.setup>, fetch = serve()) {
    renderAt('/orders/new', fetch);
    await chooseProduct(user, 'Cat wand');
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Cat wands by dates');
    const [first] = await blocks();
    const block = within(first as HTMLElement);
    await user.click(block.getByRole('checkbox', { name: 'Any material' }));
    await user.click(block.getByRole('radio', { name: 'Any filament' }));
    await user.click(block.getByRole('button', { name: 'Copy to all parts' }));
    return {
      fetch,
      total: () => screen.getByRole('textbox', { name: 'Kits in total' }),
      quantity: (row: number) => screen.getByRole('textbox', { name: `Quantity ${row}` }),
      date: (row: number) => screen.getByLabelText(`Date ${row}`),
      save: () => user.click(screen.getByRole('button', { name: 'Create order' })),
    };
  }

  it('an order with one date has its total and deadline in one section, and sends no other dates', async () => {
    const user = userEvent.setup();
    const form = await wandForm(user);
    const section = within(screen.getByRole('region', { name: 'How many and when' }));
    await user.clear(form.total());
    await user.type(form.total(), '1000');
    fireEvent.change(section.getByLabelText('Deadline'), { target: { value: '2027-01-31' } });
    await form.save();
    await waitFor(() => expect(writes(form.fetch)).toHaveLength(1));
    expect(writes(form.fetch)[0]?.body).toMatchObject({
      target: { kits: 1000 },
      deadline: '2027-01-31T23:59:00.000Z',
      earlier: [],
    });
  });

  it('splitting by dates takes over the deadline and never fills in a quantity', async () => {
    const user = userEvent.setup();
    const form = await wandForm(user);
    await user.clear(form.total());
    await user.type(form.total(), '1000');
    fireEvent.change(screen.getByLabelText('Deadline'), { target: { value: '2026-12-28' } });
    await user.click(screen.getByRole('button', { name: 'Split by dates' }));
    expect(screen.queryByLabelText('Deadline')).toBeNull();
    expect(form.date(1)).toHaveValue('2026-12-28');
    expect(form.quantity(1)).toHaveValue('');
    await user.type(form.quantity(1), '100');
    await user.tab();
    expect(screen.getByText('900 missing.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add a date' }));
    expect(form.quantity(2)).toHaveValue('');
    expect(form.date(2)).toHaveValue('');

    await form.save();
    expect(await screen.findByText('Say how many.')).toBeInTheDocument();
    expect(writes(form.fetch)).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Remove date 2' }));
    await form.save();
    await waitFor(() => expect(writes(form.fetch)).toHaveLength(1));
    expect(writes(form.fetch)[0]?.body).toMatchObject({
      target: { kits: 1000 },
      deadline: null,
      earlier: [{ deadline: '2026-12-28T23:59:00.000Z', quantity: 100 }],
    });
  });

  it('more in the dates than in the total cannot be saved', async () => {
    const user = userEvent.setup();
    const form = await wandForm(user);
    await user.clear(form.total());
    await user.type(form.total(), '1000');
    await user.click(screen.getByRole('button', { name: 'Split by dates' }));
    await user.type(form.quantity(1), '1050');
    fireEvent.change(form.date(1), { target: { value: '2026-12-28' } });
    await user.tab();
    expect(screen.getByText('50 too many.')).toBeInTheDocument();
    await form.save();
    expect(writes(form.fetch)).toEqual([]);
  });

  it('a total nobody typed is the sum of the dates', async () => {
    const user = userEvent.setup();
    const form = await wandForm(user);
    await user.click(screen.getByRole('button', { name: 'Split by dates' }));
    expect(form.total()).toHaveValue('');
    await user.type(form.quantity(1), '100');
    fireEvent.change(form.date(1), { target: { value: '2026-12-28' } });
    await user.click(screen.getByRole('button', { name: 'Add a date' }));
    await user.type(form.quantity(2), '950');
    fireEvent.change(form.date(2), { target: { value: '2027-01-31' } });
    await user.tab();
    expect(form.total()).toHaveAttribute('placeholder', '1,050');
    await form.save();
    await waitFor(() => expect(writes(form.fetch)).toHaveLength(1));
    expect(writes(form.fetch)[0]?.body).toMatchObject({
      target: { kits: 1050 },
      deadline: '2027-01-31T23:59:00.000Z',
      earlier: [{ deadline: '2026-12-28T23:59:00.000Z', quantity: 100 }],
    });
  });

  it('removing the last date brings back an empty deadline', async () => {
    const user = userEvent.setup();
    await wandForm(user);
    fireEvent.change(screen.getByLabelText('Deadline'), { target: { value: '2026-12-28' } });
    await user.click(screen.getByRole('button', { name: 'Split by dates' }));
    await user.click(screen.getByRole('button', { name: 'Remove date 1' }));
    expect(screen.getByLabelText('Deadline')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Split by dates' })).toBeInTheDocument();
  });

  it('an order with dates opens with its total typed', async () => {
    const change = { earlier: [{ deadline: '2026-11-10T21:59:00.000Z', quantity: 5 }] };
    renderAt(`/orders/${ORDER}/edit`, serve({ change }));
    const total = await screen.findByRole('textbox', { name: 'Kits in total' }, { timeout: 5000 });
    expect(total).toHaveValue('20');
    expect(screen.getByRole('textbox', { name: 'Quantity 1' })).toHaveValue('5');
    expect(screen.getByLabelText('Date 1')).toHaveValue('2026-11-10');
    expect(screen.getByRole('textbox', { name: 'Quantity 2' })).toHaveValue('15');
    expect(screen.getByLabelText('Date 2')).toHaveValue('2026-11-20');
  });

  it('saving an order sends back the moments of the dates nobody changed', async () => {
    const user = userEvent.setup();
    const early = '2026-11-10T10:00:00.000Z';
    const fetch = serve({ change: { earlier: [{ deadline: early, quantity: 5 }] } });
    renderAt(`/orders/${ORDER}/edit`, fetch);
    const last = await screen.findByLabelText('Date 2', {}, { timeout: 5000 });
    fireEvent.change(last, { target: { value: '2026-11-25' } });
    await user.click(screen.getByRole('button', { name: 'Save order' }));
    await waitFor(() => expect(writes(fetch)).toHaveLength(1));
    expect(writes(fetch)[0]?.body).toMatchObject({
      deadline: '2026-11-25T23:59:00.000Z',
      earlier: [{ deadline: early, quantity: 5 }],
    });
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
              { roleId: 'r-body', materials: ['PLA'], mode: 'any', values: [] },
              { roleId: 'r-ears', materials: null, mode: 'any', values: [] },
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
    const list = await screen.findByRole('listbox');
    expect(within(list).getByRole('group', { name: 'Cat wand' })).toHaveTextContent(
      /Wand handle.*Feather clip A.*Feather clip B/,
    );
    await user.click(within(list).getByRole('option', { name: 'Wand handle' }));
    expect(screen.getByRole('button', { name: /Part/ })).toHaveTextContent(
      'Wand handle · Cat wand',
    );
    await waitFor(async () => expect(await blocks()).toHaveLength(1));
    expect(screen.queryByRole('button', { name: 'Copy to all parts' })).toBeNull();

    await user.click(screen.getByRole('button', { name: /Part/ }));
    await user.click(await screen.findByRole('option', { name: 'Laser mouse' }));
    await waitFor(async () => expect(await blocks()).toHaveLength(2));
    expect(screen.getByRole('button', { name: 'Copy to all parts' })).toBeInTheDocument();
  });

  it('copying copies materials, mode and values', async () => {
    const user = userEvent.setup();
    renderAt('/orders/new', serve());
    await chooseProduct(user, 'Cat wand');
    const [first, second, third] = await blocks();
    const block = within(first as HTMLElement);
    await user.click(block.getByRole('checkbox', { name: 'PLA' }));
    await user.click(block.getByRole('checkbox', { name: 'PETG' }));
    await user.click(block.getByRole('button', { name: 'Add a colour' }));
    await user.click(await screen.findByRole('menuitem', { name: 'black' }));
    await user.click(block.getByRole('button', { name: 'Copy to all parts' }));
    for (const other of [second, third]) {
      const copy = within(other as HTMLElement);
      expect(copy.getByRole('checkbox', { name: 'PLA' })).toBeChecked();
      expect(copy.getByRole('checkbox', { name: 'PETG' })).toBeChecked();
      expect(copy.getByRole('radio', { name: 'Named colours' })).toBeChecked();
      expect(copy.getByRole('button', { name: 'Remove black' })).toBeInTheDocument();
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

  const effectNames = (block: ReturnType<typeof within>) =>
    within(block.getByRole('group', { name: 'Effect' }))
      .getAllByRole('checkbox')
      .map((chip) => chip.closest('label')?.textContent);

  it('offers the effects the farm’s filaments have, and saves the chosen ones', async () => {
    const user = userEvent.setup();
    const fetch = serve({ farmEffects: effects });
    renderAt('/orders/new', fetch);
    await chooseProduct(user, 'Laser mouse');
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Laser mice');
    const [first, second] = await blocks();
    const block = within(first as HTMLElement);
    await block.findByRole('group', { name: 'Effect' });
    expect(effectNames(block)).toEqual(['Ordinary', 'Matte', 'Glow', 'Any effect']);
    const chip = (name: string) => block.getByRole('checkbox', { name });
    expect(chip('Any effect')).toBeChecked();

    await user.click(block.getByRole('checkbox', { name: 'PLA' }));
    await user.click(block.getByRole('radio', { name: 'Any filament' }));
    await user.click(chip('Matte'));
    expect(chip('Any effect')).not.toBeChecked();
    await waitFor(() => expect(previews(fetch).at(-1)?.body).toMatchObject({ effects: [MATTE] }));
    // The last chip turned off leaves any effect, so the rule is never unfinished.
    await user.click(chip('Matte'));
    expect(chip('Any effect')).toBeChecked();
    await user.click(chip('Ordinary'));
    await user.click(chip('Glow'));

    const other = within(second as HTMLElement);
    await user.click(other.getByRole('checkbox', { name: 'PLA' }));
    await user.click(other.getByRole('radio', { name: 'Any filament' }));
    await user.click(screen.getByRole('button', { name: 'Create order' }));
    await waitFor(() => expect(writes(fetch)).toHaveLength(1));
    expect(writes(fetch)[0]?.body).toMatchObject({
      parts: [{ rules: [{ effects: ['ordinary', GLOW] }, { effects: null }] }],
    });
  });

  it('has no effects while no filament has one, except those the rule names', async () => {
    const view = renderAt('/orders/new', serve());
    const [first] = await blocks();
    expect(within(first as HTMLElement).queryByRole('group', { name: 'Effect' })).toBeNull();
    view.unmount();

    renderAt(`/orders/${ORDER}/edit`, serve({ ruleEffects: [GLOW] }));
    const [handle] = await blocks();
    const block = within(handle as HTMLElement);
    await block.findByRole('group', { name: 'Effect' });
    expect(effectNames(block)).toEqual(['Ordinary', 'Glow', 'Any effect']);
    expect(block.getByRole('checkbox', { name: 'Glow' })).toBeChecked();
  });

  it('exact filaments have no effects of their own', async () => {
    const user = userEvent.setup();
    const fetch = serve({ farmEffects: effects, ruleEffects: [MATTE] });
    renderAt(`/orders/${ORDER}/edit`, fetch);
    const [handle] = await blocks();
    const block = within(handle as HTMLElement);
    await block.findByRole('group', { name: 'Effect' });
    await user.click(block.getByRole('radio', { name: 'Exact filaments' }));
    expect(block.queryByRole('group', { name: 'Effect' })).toBeNull();
    await user.click(block.getByRole('button', { name: 'Add a filament' }));
    await user.click(await screen.findByRole('button', { name: /Furball PLA Black/ }));
    await waitFor(() =>
      expect(previews(fetch).at(-1)?.body).toMatchObject({ mode: 'filament', effects: null }),
    );
  });

  it('copying to all parts copies the effects', async () => {
    const user = userEvent.setup();
    renderAt('/orders/new', serve({ farmEffects: effects }));
    const [first, second] = await blocks();
    await user.click(await within(first as HTMLElement).findByRole('checkbox', { name: 'Matte' }));
    await user.click(
      within(first as HTMLElement).getByRole('button', { name: 'Copy to all parts' }),
    );
    expect(within(second as HTMLElement).getByRole('checkbox', { name: 'Matte' })).toBeChecked();
  });

  it('an order’s rule says its effects after the colours', async () => {
    const view = renderAt(`/orders/${ORDER}`, serve({ ruleEffects: [MATTE, 'ordinary'] }));
    expect(await screen.findByText('Wand handle: black · matte, ordinary (PLA)')).toBeVisible();
    view.unmount();
    renderAt(`/orders/${ORDER}`, serve());
    expect(await screen.findByText('Wand handle: black (PLA)')).toBeVisible();
  });

  const goneGlow = effects.map((one) =>
    one.id === GLOW ? { ...one, filamentIds: [], deleted: true } : one,
  );

  it('an order says that a colour and an effect of its rule were deleted', async () => {
    renderAt(
      `/orders/${ORDER}`,
      serve({ farmEffects: goneGlow, ruleEffects: [GLOW], colourDeleted: true }),
    );
    expect(
      await screen.findByText('Wand handle: black (deleted) · glow (deleted) (PLA)'),
    ).toBeVisible();
  });

  it('a rule keeps its deleted colour and effect until they are taken out', async () => {
    const user = userEvent.setup();
    renderAt(
      `/orders/${ORDER}/edit`,
      serve({ farmEffects: goneGlow, ruleEffects: [GLOW], colourDeleted: true }),
    );
    const [handle, clip] = await blocks();
    const block = within(handle as HTMLElement);
    await block.findByRole('group', { name: 'Effect' });
    expect(effectNames(block)).toEqual(['Ordinary', 'Matte', 'Glow (deleted)', 'Any effect']);
    // The other colours of the order are not offered them.
    expect(effectNames(within(clip as HTMLElement))).toEqual(['Ordinary', 'Matte', 'Any effect']);
    await user.click(block.getByRole('button', { name: 'Remove black (deleted)' }));
    await user.click(block.getByRole('button', { name: 'Add a colour' }));
    expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual([
      'grey',
    ]);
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
    // One of the three is corrected: its row and the sum say so.
    const marks = within(accepts).getAllByText('Corrected weight');
    expect(marks.map((mark) => mark.parentElement?.title)).toEqual([
      'Corrected for the printers the spools were on. Spoolman has 1,530 g.',
      'Corrected for the printers the spools were on. Spoolman has 530 g.',
    ]);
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

  it('an order shows what it needs of each part and what it made', async () => {
    renderAt(`/orders/${ORDER}`, serve());
    const table = await screen.findByRole('table', { name: 'Parts' });
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual(['Part', 'Needed', 'Made', 'Printing', 'Left', 'Queue']);
    const clip = await within(table).findByRole('row', { name: /Feather clip A/ });
    expect(
      within(clip)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual(['Feather clip Anot in a queue', '20 + 2', '12', '0', '10', 'not in a queue']);
    expect(screen.getByText('8 of 20 kits made')).toBeInTheDocument();
  });

  it('calls the Made column «Зроблено» in Ukrainian', async () => {
    renderAt(`/orders/${ORDER}`, serve({ language: 'uk' }));
    const table = await screen.findByRole('table', { name: 'Деталі' });
    expect(within(table).getByRole('columnheader', { name: 'Зроблено' })).toBeInTheDocument();
  });

  it('a manager corrects the parts made, every part in one change', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderAt(`/orders/${ORDER}`, fetch);
    await user.click(await screen.findByRole('button', { name: 'Correct the parts made' }));
    const dialog = await screen.findByRole('dialog', { name: 'Correct the parts made' });
    const clipB = within(dialog).getByRole('textbox', { name: 'Feather clip B' });
    await user.clear(clipB);
    await user.type(clipB, '12');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(writes(fetch)).toEqual([
        {
          method: 'PATCH',
          path: `/api/orders/${ORDER}`,
          body: { made: { [HANDLE]: 10, [CLIP_A]: 12, [CLIP_B]: 12 } },
        },
      ]),
    );
  });

  it('a person without orders.manage cannot correct the parts made', async () => {
    renderAt(`/orders/${ORDER}`, serve({ user: viewer }));
    await screen.findByRole('table', { name: 'Parts' });
    expect(screen.queryByRole('button', { name: 'Correct the parts made' })).toBeNull();
  });

  it('a person who manages the catalog adds a customer from the order form and it is chosen', async () => {
    const user = userEvent.setup();
    const fetch = serve({ user: cataloguer });
    renderAt('/orders/new', fetch);
    await chooseProduct(user, 'Laser mouse');
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Laser mice for the cat café');
    await user.click(screen.getByRole('button', { name: 'Add customer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add customer' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Whisker Café');
    await user.click(within(dialog).getByRole('button', { name: 'Add customer' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // The dialog's own form does not submit the order.
    expect(writes(fetch)).toEqual([
      { method: 'POST', path: '/api/customers', body: { name: 'Whisker Café' } },
    ]);
    expect(screen.getByRole('button', { name: /Customer/ })).toHaveTextContent('Whisker Café');

    const [body, ears] = await blocks();
    for (const block of [body, ears] as HTMLElement[]) {
      await user.click(within(block).getByRole('checkbox', { name: 'Any material' }));
      await user.click(within(block).getByRole('radio', { name: 'Any filament' }));
    }
    await user.click(screen.getByRole('button', { name: 'Create order' }));
    await waitFor(() => expect(writes(fetch)).toHaveLength(2));
    expect(writes(fetch)[1]).toMatchObject({
      method: 'POST',
      path: '/api/orders',
      body: { name: 'Laser mice for the cat café', customerId: CAFE },
    });
  });

  it('a person who cannot manage the catalog sees no way to add a customer in the order form', async () => {
    renderAt('/orders/new', serve());
    await screen.findByRole('button', { name: /Customer/ }, { timeout: 5000 });
    expect(screen.queryByRole('button', { name: 'Add customer' })).toBeNull();
  });
});
