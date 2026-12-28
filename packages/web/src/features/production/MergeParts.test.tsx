import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import { fakeFetch, me, PRODUCTION_VIEWS, TEST_NOW } from '../../test/fixtures.ts';

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const id = (n: number) => `00000000-0000-4000-8000-00000000a00${n}`;
const WAND = id(1);
const POST = id(2);
const MOUSE = id(3);
const KITTEN = id(4);
const GONE = id(9);

const part = (
  partId: string,
  name: string,
  colours: string[] = [''],
  mergedNames: string[] = [],
) => ({
  id: partId,
  name,
  archived: false,
  imageId: null,
  roles: colours.map((colour, position) => ({ id: `${partId} ${colour}`, name: colour, position })),
  mergedNames,
});

const nothing = {
  products: [],
  plates: [],
  orders: [],
  closedOrders: 0,
  rows: 0,
  prints: 0,
  running: 0,
  pauses: false,
  obstacles: [],
};

const settings = { language: 'en', timeZone: 'UTC' };

function serve({ permissions = ['catalog.merge'], preview = nothing as object } = {}) {
  let parts = [
    part(WAND, 'Wand plug', [''], ['Old plug']),
    part(POST, 'Post plug'),
    part(MOUSE, 'Laser mouse', ['body', 'ears']),
    part(KITTEN, 'Laser kitten', ['Ears', 'coat']),
  ];
  const user = me({
    username: 'tabby',
    permissions: ['printers.view', ...PRODUCTION_VIEWS, ...permissions],
  });
  return fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/settings') {
      return { status: 200, body: { farm: settings, mine: {}, effective: settings } };
    }
    if (path === '/api/parts') return { status: 200, body: parts };
    if (path === `/api/parts/${GONE}`) return { status: 200, body: parts[0] };
    if (path === '/api/products') {
      const lines = [{ partId: POST, quantity: 1, margin: null }];
      return {
        status: 200,
        body: [{ id: 'p1', name: 'Scratching post', customerId: null, archived: false, lines }],
      };
    }
    if (path.endsWith('/merge/preview')) return { status: 200, body: preview };
    if (path.endsWith('/merge') && method === 'POST') {
      const gone = (body as { from: Array<{ partId: string }> }).from.map((one) => one.partId);
      parts = parts.filter((one) => !gone.includes(one.id));
      return { status: 200, body: parts.find((one) => path.includes(one.id)) };
    }
    if (path.startsWith('/api/parts/')) return { status: 404, body: { error: 'none' } };
    const lists = ['notifications', 'printers', 'places', 'orders', 'plates', 'customers'];
    return lists.includes(path.slice('/api/'.length))
      ? { status: 200, body: [] }
      : { status: 404, body: { error: 'none' } };
  });
}

function open(partId: string, options?: Parameters<typeof serve>[0]) {
  const fetch = serve(options);
  const history = createMemoryHistory({ initialEntries: [`/parts/${partId}`] });
  render(<App fetch={fetch} clock={new FakeClock(TEST_NOW)} history={history} />);
  return { fetch, history, user: userEvent.setup() };
}

async function pick(user: ReturnType<typeof userEvent.setup>, name: RegExp) {
  await user.click(await screen.findByRole('button', { name: 'Merge' }));
  // The dialog's code loads on the first press; until then a stand-in has its title.
  await user.click(await screen.findByRole('checkbox', { name }, { timeout: 5000 }));
  return screen.getByRole('dialog', { name: 'Merge with another part' });
}

beforeEach(() => vi.stubGlobal('WebSocket', SilentSocket));
afterEach(() => vi.unstubAllGlobals());

describe('merging parts', () => {
  it('says what changes and merges the picked part into the open one', async () => {
    const { fetch, user } = open(WAND, {
      preview: {
        ...nothing,
        products: [
          { id: 'p1', name: 'Scratching post', quantity: null },
          { id: 'p2', name: 'Play set', quantity: 3 },
        ],
        plates: [{ id: 'pl1', name: 'Post plugs x9' }],
        orders: [{ id: 'o1', name: 'Ten posts', completes: true }],
        closedOrders: 2,
        rows: 1,
        prints: 14,
        running: 1,
      },
    });
    const dialog = await pick(user, /Post plug.*Scratching post/);
    const changes = await within(dialog).findByRole('region', { name: 'What changes' });
    expect(
      within(changes)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      'Products: Scratching post and Play set (now 3 of it)',
      'Plates: Post plugs x9',
      'Orders in work: Ten posts',
      'Done at once, as the parts of both count together: Ten posts',
      '2 closed orders',
      '1 queue row',
      '14 prints',
      '1 of them prints now and goes on',
    ]);
    expect(changes).toHaveTextContent(
      'Post plug will be gone and Wand plug takes its place everywhere. This cannot be undone.',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Merge' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(fetch.calls).toContainEqual({
      method: 'POST',
      path: `/api/parts/${WAND}/merge`,
      body: { from: [{ partId: POST }] },
    });
  });

  it('goes to the other part when that one stays', async () => {
    const { fetch, history, user } = open(WAND);
    const dialog = await pick(user, /Post plug/);
    await user.click(within(dialog).getByRole('radio', { name: /Post plug/ }));
    await within(dialog).findByText(/Wand plug will be gone and Post plug takes its place/);
    await user.click(within(dialog).getByRole('button', { name: 'Merge' }));
    await screen.findByRole('heading', { name: 'Post plug' });
    expect(history.location.pathname).toBe(`/parts/${POST}`);
    expect(fetch.calls).toContainEqual({
      method: 'POST',
      path: `/api/parts/${POST}/merge`,
      body: { from: [{ partId: WAND }] },
    });
  });

  it('names what is in the way and keeps the button off', async () => {
    const { user } = open(WAND, {
      preview: {
        ...nothing,
        obstacles: [
          { kind: 'order', partId: POST, orderId: 'o1', name: 'Two-tone posts' },
          { kind: 'row', partId: POST, queueId: 'q', name: null, preset: 'day', owner: 'Cat room' },
          { kind: 'plate', partId: POST, plateId: 'pl1', name: 'Plugs', version: 2 },
        ],
      },
    });
    const dialog = await pick(user, /Post plug/);
    const alert = await within(dialog).findByRole('alert');
    expect(
      within(alert)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Order Two-tone posts', 'Queue Day, Cat room', 'Plate Plugs, version 2']);
    expect(within(alert).getByRole('link', { name: /Two-tone/ })).toHaveAttribute(
      'href',
      '/orders/o1',
    );
    expect(within(dialog).getByRole('button', { name: 'Merge' })).toBeDisabled();
  });

  it('pairs the colours by name, and changing one swaps the two', async () => {
    const { fetch, user } = open(MOUSE);
    const dialog = await pick(user, /Laser kitten/);
    const colours = await within(dialog).findByRole('group', { name: 'Colours of Laser kitten' });
    const asked = () =>
      fetch.calls.filter((call) => call.path.endsWith('/merge/preview')).at(-1)?.body;
    await waitFor(() =>
      expect(asked()).toEqual({
        from: [
          {
            partId: KITTEN,
            colours: { [`${KITTEN} Ears`]: `${MOUSE} ears`, [`${KITTEN} coat`]: `${MOUSE} body` },
          },
        ],
      }),
    );
    await user.click(within(colours).getByRole('button', { name: /Ears/ }));
    await user.click(await screen.findByRole('option', { name: 'body' }));
    await waitFor(() =>
      expect(asked()).toEqual({
        from: [
          {
            partId: KITTEN,
            colours: { [`${KITTEN} Ears`]: `${MOUSE} body`, [`${KITTEN} coat`]: `${MOUSE} ears` },
          },
        ],
      }),
    );
  });

  it('finds a part by its old name and by a product', async () => {
    const { user } = open(MOUSE);
    await user.click(await screen.findByRole('button', { name: 'Merge' }));
    const search = await screen.findByRole('searchbox', { name: 'Search by part or product' });
    const dialog = screen.getByRole('dialog', { name: 'Merge with another part' });
    const names = () =>
      within(dialog)
        .queryAllByRole('checkbox')
        .map((box) => box.closest('li')?.textContent);
    await user.type(search, 'old');
    expect(names()).toEqual([expect.stringContaining('Wand plug')]);
    await user.clear(search);
    await user.type(search, 'scratching');
    await waitFor(() => expect(names()).toEqual([expect.stringContaining('Post plug')]));
  });

  it('has no button without catalog.merge', async () => {
    open(WAND, { permissions: ['catalog.manage'] });
    await screen.findByRole('button', { name: 'Archive' });
    expect(screen.queryByRole('button', { name: 'Merge' })).toBeNull();
  });

  it('shows the old names, and an old link leads to the part', async () => {
    const { history } = open(GONE);
    await screen.findByRole('heading', { name: 'Wand plug' });
    expect(history.location.pathname).toBe(`/parts/${WAND}`);
    expect(screen.getByText('Merged from: Old plug')).toBeVisible();
  });

  it('says that an unknown part is gone', async () => {
    open(id(8));
    expect(await screen.findByText('That part no longer exists.')).toBeVisible();
  });
});
