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
const WAND = '00000000-0000-4000-8000-00000000b001';
const BLACK = '00000000-0000-4000-8000-00000000e001';
const ORDER = '00000000-0000-4000-8000-00000000f001';
const BATCH_3 = '00000000-0000-4000-8000-00000000f103';
const FREE_LOT = '00000000-0000-4000-8000-0000000a0001';
const HELD_LOT = '00000000-0000-4000-8000-0000000a0002';
const CLIP_FREE_LOT = '00000000-0000-4000-8000-0000000a0003';
const CLIP_HELD_LOT = '00000000-0000-4000-8000-0000000a0004';
const black = { 'r-1': { kind: 'named', namedColourId: BLACK } };

const manager = me({
  username: 'tabby',
  permissions: ['printers.view', ...PRODUCTION_VIEWS, 'stock.adjust'],
});
const viewer = me({ username: 'tom', permissions: ['printers.view', ...PRODUCTION_VIEWS] });

const parts = [HANDLE, CLIP_A, CLIP_B].map((id, i) => ({
  id,
  name: ['Wand handle', 'Feather clip A', 'Feather clip B'][i],
  archived: false,
  imageId: null,
  roles: [{ id: `r-${i}`, name: '', position: 0 }],
}));

const products = [
  {
    id: WAND,
    name: 'Cat wand',
    customerId: null,
    archived: false,
    lines: parts.map((part) => ({ partId: part.id, quantity: 1, margin: null })),
  },
];

const lots = [
  {
    id: FREE_LOT,
    partId: HANDLE,
    batchId: null,
    count: 7,
    filaments: { 'r-0': { kind: 'named', namedColourId: BLACK } },
  },
  {
    id: HELD_LOT,
    partId: HANDLE,
    batchId: BATCH_3,
    count: 5,
    filaments: {},
  },
  { id: CLIP_FREE_LOT, partId: CLIP_A, batchId: null, count: 2, filaments: black },
  { id: CLIP_HELD_LOT, partId: CLIP_A, batchId: BATCH_3, count: 3, filaments: black },
];

const orders = [
  {
    id: ORDER,
    name: 'Cat wands',
    queueId: '00000000-0000-4000-8000-00000000d001',
    priority: 1,
    deadline: null,
    customerId: null,
    target: { kind: 'product', productId: WAND, kits: 20 },
    batchSize: 5,
    state: 'active',
    parts: [],
    createdAt: '2026-10-20T10:00:00.000Z',
    batches: [{ id: BATCH_3, number: 3, quantity: 5, state: 'open', parts: [] }],
    demand: {},
  },
];

const movements = [
  {
    id: 'm3',
    lotId: HELD_LOT,
    partId: HANDLE,
    delta: -1,
    reason: 'corrected',
    batchId: BATCH_3,
    orderId: ORDER,
    runId: null,
    userId: manager.id,
    note: '',
    counted: { from: 5, to: 4, scope: 'lot' },
    at: '2026-10-26T13:00:00.000Z',
  },
  {
    id: 'm2',
    lotId: FREE_LOT,
    partId: HANDLE,
    delta: -1,
    reason: 'corrected',
    batchId: null,
    orderId: null,
    runId: null,
    userId: manager.id,
    note: 'One cracked on the shelf, thrown away.',
    counted: { from: 13, to: 12, scope: 'lot' },
    at: '2026-10-26T12:00:00.000Z',
  },
  {
    id: 'm1',
    lotId: HELD_LOT,
    partId: HANDLE,
    delta: 5,
    reason: 'reserved',
    batchId: BATCH_3,
    orderId: ORDER,
    runId: null,
    userId: null,
    note: '',
    counted: null,
    at: '2026-10-26T10:00:00.000Z',
  },
  {
    id: 'm0',
    lotId: FREE_LOT,
    partId: HANDLE,
    delta: 13,
    reason: 'corrected',
    batchId: null,
    orderId: null,
    runId: null,
    userId: manager.id,
    note: '',
    counted: { from: 0, to: 13, scope: 'part' },
    at: '2026-10-26T09:00:00.000Z',
  },
];

function serve(user: Me = manager, takes: unknown[] = []) {
  const settings = {
    farm: { language: 'en', timeZone: 'UTC', stockFeature: 'on' },
    mine: {},
    effective: { language: 'en', timeZone: 'UTC', stockFeature: 'on' },
  };
  return fakeFetch((method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/settings') return { status: 200, body: settings };
    if (['/api/notifications', '/api/printers', '/api/places'].includes(path)) {
      return { status: 200, body: [] };
    }
    if (path === '/api/parts') return { status: 200, body: parts };
    if (path === '/api/products') return { status: 200, body: products };
    if (path === '/api/orders') return { status: 200, body: orders };
    if (path === '/api/named-colours') {
      return {
        status: 200,
        body: [{ id: BLACK, name: 'black', hex: '111111', filamentIds: [] }],
      };
    }
    if (path === '/api/stock') {
      return {
        status: 200,
        body: [
          { partId: HANDLE, free: 7, reserved: 5 },
          { partId: CLIP_A, free: 2, reserved: 3 },
        ],
      };
    }
    if (path === '/api/stock/lots') return { status: 200, body: lots };
    if (path === '/api/stock/movements') return { status: 200, body: movements };
    if (method === 'POST' && path.endsWith('/count/preview')) {
      return { status: 200, body: { takes } };
    }
    if ((method === 'POST' || method === 'PUT') && path.startsWith('/api/stock/')) {
      return { status: method === 'POST' ? 201 : 200, body: { orderIds: [], partIds: [] } };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

function renderAt(path: string, fetch: typeof globalThis.fetch) {
  return render(
    <App fetch={fetch} clock={clock} history={createMemoryHistory({ initialEntries: [path] })} />,
  );
}

function writes(fetch: ReturnType<typeof serve>) {
  return fetch.calls.filter(
    (call) => call.method !== 'GET' && !call.path.endsWith('/count/preview'),
  );
}

describe('stock screens', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('lists one row per colour and holder, with no date', async () => {
    renderAt('/stock', serve());
    const handle = await screen.findByRole('region', { name: 'Wand handle' });
    expect(handle).toHaveTextContent('7 free');
    expect(handle).toHaveTextContent('5 held by batches');
    const rows = await within(handle).findAllByRole('row');
    expect(within(handle).queryByRole('columnheader', { name: 'Added' })).toBeNull();
    expect(rows[1]).toHaveTextContent('black');
    expect(rows[1]).toHaveTextContent('Free');
    await waitFor(() => expect(rows[2]).toHaveTextContent('Batch 3 of “Cat wands”'));
    expect(rows[2]).toHaveTextContent('colour unknown');
  });

  it('sets the free parts counted on the table and leaves the batch alone', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderAt('/stock', fetch);
    const clip = await screen.findByRole('region', { name: 'Feather clip A' });
    await user.click(within(clip).getByRole('button', { name: 'Set count of Feather clip A' }));
    const dialog = await screen.findByRole('dialog', { name: 'Set count: Feather clip A' });
    const free = within(dialog).getByRole('textbox', { name: 'How many free ones do you have?' });
    expect(free).toHaveValue('2');
    expect(free).toHaveFocus();
    const batch = await within(dialog).findByRole('textbox', { name: 'Batch 3 box, Cat wands' });
    expect(batch).toHaveValue('3');
    expect(dialog).toHaveTextContent('In all: 5');
    await user.keyboard('7');
    await user.tab();
    expect(dialog).toHaveTextContent('In all: 10');
    await user.click(within(dialog).getByRole('button', { name: 'Save count' }));
    await waitFor(() =>
      expect(writes(fetch)).toEqual([
        {
          method: 'PUT',
          path: `/api/stock/parts/${CLIP_A}/count`,
          body: { lots: [{ batchId: null, filaments: black, count: 7 }] },
        },
      ]),
    );
  });

  it('says before saving which batch boxes take the loose parts and how many stay free', async () => {
    const user = userEvent.setup();
    const fetch = serve(manager, [
      { batchId: BATCH_3, orderId: ORDER, batchNumber: 3, filaments: black, count: 3 },
      { batchId: null, orderId: ORDER, batchNumber: 4, filaments: black, count: 1 },
    ]);
    renderAt('/stock', fetch);
    const clip = await screen.findByRole('region', { name: 'Feather clip A' });
    await user.click(within(clip).getByRole('button', { name: 'Set count of Feather clip A' }));
    const dialog = await screen.findByRole('dialog', { name: 'Set count: Feather clip A' });
    expect(dialog).not.toHaveTextContent('put them in its box');
    await user.keyboard('7');
    await user.tab();
    const going = await within(dialog).findByRole('list', { name: 'Where the free ones go' });
    expect(
      within(going)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      'Batch 3 of “Cat wands” takes 3 of these: put them in its box.',
      'Batch 4 of “Cat wands” takes 1 of these: put it in its box.',
      '3 stay free.',
    ]);
    expect(
      fetch.calls.find((call) => call.path === `/api/stock/parts/${CLIP_A}/count/preview`)?.body,
    ).toEqual({ lots: [{ batchId: null, filaments: black, count: 7 }] });
  });

  it('a batch counted too sets only that batch', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderAt('/stock', fetch);
    const clip = await screen.findByRole('region', { name: 'Feather clip A' });
    await user.click(within(clip).getByRole('button', { name: 'Set count of Feather clip A' }));
    const dialog = await screen.findByRole('dialog', { name: 'Set count: Feather clip A' });
    const batch = await within(dialog).findByRole('textbox', { name: 'Batch 3 box, Cat wands' });
    await user.clear(batch);
    await user.type(batch, '1');
    await user.click(within(dialog).getByRole('button', { name: 'Save count' }));
    await waitFor(() =>
      expect(writes(fetch)).toEqual([
        {
          method: 'PUT',
          path: `/api/stock/parts/${CLIP_A}/count`,
          body: { lots: [{ batchId: BATCH_3, filaments: black, count: 1 }] },
        },
      ]),
    );
  });

  it('a part with no stock, found by name, gets its free count in one step', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderAt('/stock', fetch);
    await screen.findByRole('region', { name: 'Wand handle' });
    expect(screen.queryByRole('region', { name: 'Feather clip B' })).toBeNull();
    await user.type(screen.getByRole('searchbox', { name: 'Search parts' }), 'clip B');
    const clip = await screen.findByRole('region', { name: 'Feather clip B' });
    await user.click(within(clip).getByRole('button', { name: 'Set count of Feather clip B' }));
    const dialog = await screen.findByRole('dialog', { name: 'Set count: Feather clip B' });
    await user.keyboard('4{Enter}');
    await waitFor(() =>
      expect(writes(fetch)).toEqual([
        {
          method: 'PUT',
          path: `/api/stock/parts/${CLIP_B}/count`,
          body: { lots: [{ batchId: null, filaments: {}, count: 4 }] },
        },
      ]),
    );
    expect(dialog).not.toBeInTheDocument();
  });

  it('a part on hand in two colours gets free parts and batches per colour, free first', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderAt('/stock', fetch);
    const handle = await screen.findByRole('region', { name: 'Wand handle' });
    await user.click(within(handle).getByRole('button', { name: 'Set count of Wand handle' }));
    const dialog = await screen.findByRole('dialog', { name: 'Set count: Wand handle' });
    const blackGroup = await within(dialog).findByRole('group', { name: 'black' });
    const blackFree = within(blackGroup).getByRole('textbox', { name: 'Free' });
    expect(blackFree).toHaveValue('7');
    expect(blackFree).toHaveFocus();
    const unknown = within(dialog).getByRole('group', { name: 'colour unknown' });
    const unknownFree = within(unknown).getByRole('textbox', { name: 'Free' });
    expect(unknownFree).toHaveValue('0');
    expect(
      await within(unknown).findByRole('textbox', { name: 'Batch 3 box, Cat wands' }),
    ).toHaveValue('5');
    expect(within(unknown).getAllByRole('textbox')[0]).toBe(unknownFree);
    expect(dialog).toHaveTextContent('In all: 12');
    await user.keyboard('9');
    await user.type(within(dialog).getByRole('textbox', { name: 'Note' }), 'Found two more');
    await user.click(within(dialog).getByRole('button', { name: 'Save count' }));
    await waitFor(() =>
      expect(writes(fetch)).toEqual([
        {
          method: 'PUT',
          path: `/api/stock/parts/${HANDLE}/count`,
          body: {
            lots: [
              {
                batchId: null,
                filaments: { 'r-0': { kind: 'named', namedColourId: BLACK } },
                count: 9,
              },
            ],
            note: 'Found two more',
          },
        },
      ]),
    );
  });

  it('10 cat wands adds three parts', async () => {
    const user = userEvent.setup();
    renderAt('/stock', serve());
    await user.click(await screen.findByRole('button', { name: 'Add kits' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add kits to stock' });
    const kits = within(dialog).getByRole('textbox', { name: 'Kits' });
    await user.clear(kits);
    await user.type(kits, '10');
    await user.tab();
    const adds = await within(dialog).findByRole('list', { name: 'This adds to free stock' });
    expect(
      within(adds)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Wand handle+10', 'Feather clip A+10', 'Feather clip B+10']);
    expect(within(dialog).getByRole('button', { name: 'Add 30 parts' })).toBeInTheDocument();
  });

  it('added kits are of unknown colour by default', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderAt('/stock', fetch);
    await user.click(await screen.findByRole('button', { name: 'Add kits' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add kits to stock' });
    expect(within(dialog).getByRole('radio', { name: /Not known/ })).toBeChecked();
    await user.click(within(dialog).getByRole('button', { name: /^Add \d+ parts$/ }));
    await waitFor(() =>
      expect(writes(fetch)).toEqual([
        {
          method: 'POST',
          path: '/api/stock/kits',
          body: {
            productId: WAND,
            kits: 1,
            namedColourId: null,
          },
        },
      ]),
    );
  });

  it('hides setting counts and kits without stock.adjust', async () => {
    renderAt('/stock', serve(viewer));
    await screen.findByRole('region', { name: 'Wand handle' });
    expect(screen.queryByRole('button', { name: 'Add kits' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Set count/ })).toBeNull();
  });

  it('the history of a part lists its movements with reason, count and note', async () => {
    renderAt(`/stock/${HANDLE}`, serve());
    expect(
      await screen.findByRole('heading', { level: 1, name: 'History: Wand handle' }),
    ).toBeInTheDocument();
    const table = await screen.findByRole('table', { name: 'History' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows[0]).toHaveTextContent('Countedin the batch: from 5 to 4');
    await waitFor(() => expect(rows[0]).toHaveTextContent('Batch 3 of “Cat wands”'));
    expect(rows[1]).toHaveTextContent('Countedfree: from 13 to 12');
    expect(rows[1]).toHaveTextContent('−1');
    expect(rows[1]).toHaveTextContent('free stock');
    expect(rows[1]).toHaveTextContent('tabby');
    expect(rows[1]).toHaveTextContent('One cracked on the shelf, thrown away.');
    expect(rows[2]).toHaveTextContent('Reserved');
    expect(rows[2]).toHaveTextContent('+5');
    await waitFor(() => expect(rows[2]).toHaveTextContent('Batch 3 of “Cat wands”'));
    expect(rows[3]).toHaveTextContent('Countedin all: from 0 to 13');
  });
});
