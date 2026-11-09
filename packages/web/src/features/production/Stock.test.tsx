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
    producedAt: '2026-10-25T10:00:00.000Z',
    filaments: { 'r-0': { kind: 'named', namedColourId: BLACK } },
  },
  {
    id: HELD_LOT,
    partId: HANDLE,
    batchId: BATCH_3,
    count: 5,
    producedAt: '2026-10-26T10:00:00.000Z',
    filaments: {},
  },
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
    at: '2026-10-26T10:00:00.000Z',
  },
];

function serve(user: Me = manager) {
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
      return { status: 200, body: [{ partId: HANDLE, free: 7, reserved: 5 }] };
    }
    if (path === '/api/stock/lots') return { status: 200, body: lots };
    if (path === '/api/stock/movements') return { status: 200, body: movements };
    if (method === 'POST' && path.startsWith('/api/stock/')) {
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
  return fetch.calls.filter((call) => call.method !== 'GET');
}

describe('stock screens', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('lists lots per part with their colour and who holds them', async () => {
    renderAt('/stock', serve());
    const handle = await screen.findByRole('region', { name: 'Wand handle' });
    expect(handle).toHaveTextContent('7 free');
    expect(handle).toHaveTextContent('5 held by batches');
    const rows = await within(handle).findAllByRole('row');
    expect(rows[1]).toHaveTextContent('black');
    expect(rows[1]).toHaveTextContent('Free');
    await waitFor(() => expect(rows[2]).toHaveTextContent('Batch 3 of “Cat wands”'));
    expect(rows[2]).toHaveTextContent('colour unknown');
  });

  it('stock corrections need a note', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderAt('/stock', fetch);
    const handle = await screen.findByRole('region', { name: 'Wand handle' });
    const [correct] = await within(handle).findAllByRole('button', { name: /Correct/ });
    await user.click(correct as HTMLElement);
    const dialog = await screen.findByRole('dialog', { name: 'Correct stock: Wand handle' });
    const really = within(dialog).getByRole('textbox', { name: 'Count really' });
    await user.clear(really);
    await user.type(really, '6');
    await user.tab();
    expect(dialog).toHaveTextContent('Change: −1');
    await user.click(within(dialog).getByRole('button', { name: 'Save correction' }));
    expect(writes(fetch)).toEqual([]);
    expect(within(dialog).getByRole('textbox', { name: 'Note' })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    await user.type(
      within(dialog).getByRole('textbox', { name: 'Note' }),
      'One cracked on the shelf, thrown away.',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Save correction' }));
    await waitFor(() =>
      expect(writes(fetch)).toEqual([
        {
          method: 'POST',
          path: `/api/stock/lots/${FREE_LOT}/correct`,
          body: { delta: -1, note: 'One cracked on the shelf, thrown away.' },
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
    await user.type(
      within(dialog).getByRole('textbox', { name: 'Note' }),
      'Spare cat wands from the shelf',
    );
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
            note: 'Spare cat wands from the shelf',
          },
        },
      ]),
    );
  });

  it('hides corrections and kits without stock.adjust', async () => {
    renderAt('/stock', serve(viewer));
    await screen.findByRole('region', { name: 'Wand handle' });
    expect(screen.queryByRole('button', { name: 'Add kits' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Correct/ })).toBeNull();
  });

  it('the history of a part lists its movements with reason, count and note', async () => {
    renderAt(`/stock/${HANDLE}`, serve());
    expect(
      await screen.findByRole('heading', { level: 1, name: 'History: Wand handle' }),
    ).toBeInTheDocument();
    const table = await screen.findByRole('table', { name: 'History' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows[0]).toHaveTextContent('Corrected');
    expect(rows[0]).toHaveTextContent('−1');
    expect(rows[0]).toHaveTextContent('free stock');
    expect(rows[0]).toHaveTextContent('tabby');
    expect(rows[0]).toHaveTextContent('One cracked on the shelf, thrown away.');
    expect(rows[1]).toHaveTextContent('Reserved');
    expect(rows[1]).toHaveTextContent('+5');
    await waitFor(() => expect(rows[1]).toHaveTextContent('Batch 3 of “Cat wands”'));
  });
});
