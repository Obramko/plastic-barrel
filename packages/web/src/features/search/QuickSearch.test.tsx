import { DEFAULT_SETTINGS } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import { activateLocale } from '../../i18n/i18n.ts';
import { FARM_LOCATION, fakeFetch, me, PRODUCTION_VIEWS, printer } from '../../test/fixtures.ts';
import { PAGE_NAMES } from './pages.ts';
import type { SearchAnswer, SearchHit, SearchKind } from './searchQuery.ts';

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const hit = (n: number, name: string, rest: Partial<SearchHit> = {}): SearchHit => ({
  id: id(n),
  name,
  match: 'start',
  archived: false,
  aside: null,
  ...rest,
});
const section = (kind: SearchKind, hits: SearchHit[], total = hits.length) => ({
  kind,
  total,
  hits,
});

/** What the farm answers per text; a text left out finds nothing, `null` fails. */
type Farm = Record<string, SearchAnswer['sections'] | null>;

const MOUSE: Farm = {
  mouse: [
    section('printer', [hit(1, 'Mouse')]),
    section('order', [
      hit(20, 'Mice for December', {
        aside: 'Purr parlour',
        state: 'active',
        progress: { made: 12, quantity: 40 },
      }),
    ]),
    section(
      'plate',
      Array.from({ length: 13 }, (_, n) => hit(40 + n, `Laser mouse ${n + 1}`, { match: 'word' })),
    ),
  ],
};

const ALL = [
  'printers.view',
  'printers.manage',
  'presence.view',
  'notifications.view',
  'users.manage',
  'settings.manage',
  ...PRODUCTION_VIEWS,
];

interface Options {
  path?: string;
  permissions?: string[];
  results?: 'sections' | 'list';
  delays?: Record<string, number>;
}

function open(farm: Farm, options: Options = {}) {
  const { path = '/orders', permissions = ALL, results = 'sections', delays = {} } = options;
  const asked: string[] = [];
  const settings = { ...DEFAULT_SETTINGS, searchResults: results };
  const serve = fakeFetch((_method, url, _body, query) => {
    if (url === '/api/auth/me') return { status: 200, body: me({ permissions }) };
    if (url === '/api/settings') {
      return { status: 200, body: { farm: settings, mine: {}, effective: settings } };
    }
    if (url === '/api/printers') {
      return { status: 200, body: [printer({ id: id(1), name: 'Mouse', state: 'printing' })] };
    }
    if (url === '/api/search') {
      const q = query.get('q') ?? '';
      asked.push(q);
      const sections = farm[q];
      if (sections === null) return { status: 500, body: { error: 'No' } };
      const answer: SearchAnswer = { query: q, sections: sections ?? [] };
      return {
        status: 200,
        body: q === 'ьщгіу' ? { query: 'mouse', sections: farm.mouse } : answer,
      };
    }
    if (url === '/api/locations') return { status: 200, body: [FARM_LOCATION] };
    if (['/api/orders', '/api/products', '/api/parts', '/api/places'].includes(url)) {
      return { status: 200, body: [] };
    }
    if (url === '/api/customers') {
      return { status: 200, body: [{ id: id(70), name: 'Purr parlour', archived: false }] };
    }
    return { status: 404, body: { error: 'Not here' } };
  });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const wait = delays[url.searchParams.get('q') ?? ''];
    if (wait !== undefined) await new Promise((resolve) => setTimeout(resolve, wait));
    return serve(input, init);
  };
  const history = createMemoryHistory({ initialEntries: [path] });
  render(<App fetch={fetch} history={history} />);
  return { history, asked };
}

const shortcut = (init: KeyboardEventInit = { key: 'k', code: 'KeyK' }) => {
  const event = new KeyboardEvent('keydown', {
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  act(() => {
    (document.activeElement ?? document.body).dispatchEvent(event);
  });
  return event;
};
const shell = () => screen.findByRole('complementary', { name: 'Main menu' });
const field = () => screen.findByRole('combobox', { name: 'Search' });
const chosen = () => screen.getByRole('option', { selected: true });

async function search(text: string) {
  await shell();
  shortcut();
  const user = userEvent.setup();
  await user.type(await field(), text);
  return user;
}

beforeEach(() => vi.stubGlobal('WebSocket', SilentSocket));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  activateLocale('en');
});

describe('opening the search', () => {
  it('opens on Ctrl+K whatever the keyboard layout, takes the keys from the browser, and closes on the same', async () => {
    open({});
    await shell();
    for (const keys of [
      { key: 'k', code: 'KeyK' },
      { key: 'K', code: 'KeyK' },
      { key: 'л', code: 'KeyK' },
    ]) {
      expect(shortcut(keys).defaultPrevented).toBe(true);
      expect(await field()).toHaveFocus();
      expect(shortcut(keys).defaultPrevented).toBe(true);
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    }
    // Other keys are left alone: the key where K stands on another Latin layout, and Ctrl+Shift+K.
    expect(shortcut({ key: 't', code: 'KeyK' }).defaultPrevented).toBe(false);
    expect(shortcut({ key: 'K', code: 'KeyK', shiftKey: true }).defaultPrevented).toBe(false);
    expect(shortcut({ key: 'k', code: 'KeyK', ctrlKey: false }).defaultPrevented).toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('goes by Cmd on a Mac, and says so', async () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
    open({});
    const button = within(await shell()).getByRole('button', { name: 'Search' });
    expect(button).toHaveTextContent('⌘ K');
    expect(shortcut().defaultPrevented).toBe(false);
    shortcut({ key: 'k', code: 'KeyK', ctrlKey: false, metaKey: true });
    expect(await field()).toHaveFocus();
  });

  it('opens from the sidebar, which shows the keys, and gives the focus back', async () => {
    open({});
    const button = within(await shell()).getByRole('button', { name: 'Search' });
    expect(button).toHaveTextContent('Ctrl K');
    const user = userEvent.setup();
    await user.click(button);
    expect(await field()).toHaveFocus();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(button).toHaveFocus());
  });

  it('stands third in the phone’s bottom bar', async () => {
    open({});
    await shell();
    const bar = screen.getAllByRole('navigation', { name: 'Sections' }).at(-1) as HTMLElement;
    expect([...bar.children].map((entry) => entry.textContent)).toEqual([
      'Farm',
      'Notifications',
      'Search',
      'More',
      'Account',
    ]);
    await userEvent.setup().click(within(bar).getByRole('button', { name: 'Search' }));
    expect(await field()).toHaveFocus();
  });

  it('does not open over another dialog', async () => {
    open({}, { path: '/products', permissions: [...ALL, 'catalog.manage'] });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Add product' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add product' });
    expect(shortcut().defaultPrevented).toBe(true);
    expect(screen.getAllByRole('dialog')).toEqual([dialog]);
  });

  it('is not in the walk-through', async () => {
    open({}, { path: '/walk' });
    await waitFor(() => expect(document.body.textContent).not.toBe(''));
    shortcut();
    expect(screen.queryByRole('combobox', { name: 'Search' })).toBeNull();
  });
});

describe('finding things', () => {
  it('shows what it found by section, with what each row says of itself', async () => {
    open(MOUSE);
    await search('mouse');
    const list = await screen.findByRole('listbox', { name: 'Search results' });
    const printers = within(list).getByRole('group', { name: 'Printers' });
    expect(within(printers).getByRole('option')).toHaveTextContent('MousePrinting');
    const orders = within(list).getByRole('group', { name: 'Orders' });
    expect(within(orders).getByRole('option')).toHaveTextContent(
      'Mice for DecemberPurr parlour12 of 40',
    );
    expect(chosen()).toHaveAttribute('href', `/printers/${id(1)}`);
    expect(await field()).toHaveAttribute('aria-activedescendant', chosen().id);
    expect(await field()).toHaveAttribute('aria-controls', list.id);
  });

  it('asks once after a pause, not for each letter', async () => {
    const { asked } = open(MOUSE);
    await search('mouse');
    await screen.findByRole('listbox');
    expect(asked).toEqual(['mouse']);
  });

  it('opens the rest of a section and keeps the focus in the field', async () => {
    open(MOUSE);
    const user = await search('mouse');
    const plates = await screen.findByRole('group', { name: 'Plates' });
    expect(within(plates).getAllByRole('option')).toHaveLength(6);
    await user.click(within(plates).getByRole('option', { name: '8 more' }));
    expect(within(plates).getAllByRole('option')).toHaveLength(13);
    expect(await field()).toHaveFocus();
  });

  it('shows one list when the person chose so, each row with what it is', async () => {
    open(MOUSE, { results: 'list' });
    await search('mouse');
    const list = await screen.findByRole('listbox', { name: 'Search results' });
    expect(within(list).queryByRole('group')).toBeNull();
    const rows = within(list).getAllByRole('option');
    expect(rows).toHaveLength(15);
    expect(rows[0]).toHaveTextContent('MousePrintingprinter');
    expect(rows[1]).toHaveTextContent('Mice for DecemberPurr parlour, 12 of 40order');
  });

  it('finds pages by either language’s name and none outside the person’s menu', async () => {
    open({}, { permissions: ['orders.view'] });
    const user = await search('замовл');
    expect(await screen.findByRole('option', { name: 'Orders' })).toHaveAttribute(
      'href',
      '/orders',
    );
    await user.clear(await field());
    await user.type(await field(), 'queues');
    expect(await screen.findByText('Nothing found for “queues”.')).toBeInTheDocument();
  });

  it('says which text it searched when the keyboard was on the other layout', async () => {
    open(MOUSE);
    await search('ьщгіу');
    expect(await screen.findByRole('group', { name: 'Printers' })).toBeInTheDocument();
    expect(screen.getByText(/Results for “mouse”/)).toBeInTheDocument();
  });

  it('still finds pages when the farm does not answer, and says so', async () => {
    open({ orders: null });
    await search('orders');
    expect(await screen.findByRole('option', { name: 'Orders' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Could not search the farm.');
  });

  it('still finds pages when the browser says it is offline', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    open({ orders: null });
    await shell();
    window.dispatchEvent(new Event('offline'));
    try {
      await search('orders');
      expect(await screen.findByRole('option', { name: 'Orders' })).toBeInTheDocument();
    } finally {
      window.dispatchEvent(new Event('online'));
    }
  });

  it('keeps the focus in the field when a heading is clicked', async () => {
    open(MOUSE);
    const user = await search('mouse');
    const plates = await screen.findByRole('group', { name: 'Plates' });
    await user.click(within(plates).getByText('Plates'));
    expect(await field()).toHaveFocus();
  });

  it('says what to type before anything is typed', async () => {
    open({});
    await shell();
    shortcut();
    expect(
      await screen.findByText('Type part of a name: a printer, a plate, an order, a page.'),
    ).toBeInTheDocument();
  });
});

describe('the keyboard', () => {
  it('moves with the arrows, round both ends, and opens with Enter', async () => {
    const { history } = open(MOUSE);
    const user = await search('mouse');
    await screen.findByRole('listbox');
    await user.keyboard('{ArrowUp}');
    expect(chosen()).toHaveTextContent('8 more');
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(chosen()).toHaveTextContent('Mice for December');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(history.location.pathname).toBe(`/orders/${id(20)}`));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('Enter right after typing waits for the results of what was typed', async () => {
    const farm: Farm = {
      m: [section('part', [hit(60, 'Mast')])],
      mouse: [section('part', [hit(61, 'Mouse')])],
    };
    const { history } = open(farm, { delays: { mouse: 200 } });
    const user = await search('m');
    await screen.findByRole('option', { name: 'Mast' });
    await user.type(await field(), 'ouse{Enter}');
    // The results of "m" are still in sight, and Enter opened none of them.
    expect(history.location.pathname).toBe('/orders');
    await waitFor(() => expect(history.location.pathname).toBe(`/parts/${id(61)}`));
  });

  it('chooses the first row again when the results change', async () => {
    open({ ...MOUSE, mouse1: [section('plate', [hit(40, 'Mouse 1'), hit(41, 'Mouse 12')])] });
    const user = await search('mouse');
    await screen.findByRole('listbox');
    await user.keyboard('{ArrowDown}{ArrowDown}');
    await user.type(await field(), '1');
    await waitFor(() => expect(chosen()).toHaveTextContent('Mouse 1'));
    await user.keyboard('{Backspace}');
    await waitFor(() => expect(chosen()).toHaveAttribute('href', `/printers/${id(1)}`));
  });

  it('leaves Ctrl+Enter to the browser’s new tab and stays open', async () => {
    const { history } = open(MOUSE);
    await search('mouse');
    await screen.findByRole('listbox');
    const clicks: MouseEvent[] = [];
    chosen().addEventListener('click', (event) => clicks.push(event));
    fireEvent.keyDown(await field(), { key: 'Enter', ctrlKey: true });
    // A Mac opens a new tab for Cmd and not for Ctrl, so each key stays itself.
    fireEvent.keyDown(await field(), { key: 'Enter', metaKey: true });
    expect(clicks.map(({ ctrlKey, metaKey }) => [ctrlKey, metaKey])).toEqual([
      [true, false],
      [false, true],
    ]);
    expect(history.location.pathname).toBe('/orders');
    expect(await field()).toBeInTheDocument();
  });
});

describe('where a row leads', () => {
  const FARM: Farm = {
    purr: [
      section('product', [hit(30, 'Purr machine')]),
      section('customer', [hit(70, 'Purr parlour')]),
      section('queue', [
        hit(80, 'Purr first', { preset: null, owner: { kind: 'location', ...FARM_LOCATION } }),
        hit(81, '', {
          name: null,
          preset: 'manual',
          aside: 'Purr',
          owner: { kind: 'printer', id: id(1), name: 'Purr' },
        }),
      ]),
    ],
  };

  it('leads to pages, and to a line of a list for what has no page', async () => {
    open(FARM);
    await search('purr');
    await screen.findByRole('listbox');
    expect(screen.getAllByRole('option').map((row) => row.getAttribute('href'))).toEqual([
      `/products/${id(30)}`,
      `/products?customer=${id(70)}`,
      `/queues?queue=${id(80)}&location=${FARM_LOCATION.id}`,
      `/printers/${id(1)}?tab=queues`,
    ]);
    expect(screen.getAllByRole('option').at(-1)).toHaveTextContent('ManualPurr');
  });

  it('moves to the customer’s line on the products page', async () => {
    open(FARM);
    const user = await search('purr');
    await user.click(await screen.findByRole('option', { name: 'Purr parlour' }));
    const list = await screen.findByRole('region', { name: 'Customers' });
    const line = (await within(list).findByText('Purr parlour')).closest('li');
    await waitFor(() => expect(line).toHaveFocus());
  });
});

describe('page names', () => {
  it.each(['en', 'uk'] as const)('are the menu’s own in %s', async (locale) => {
    open({}, { path: '/more' });
    await shell();
    act(() => activateLocale(locale));
    const links = within(screen.getByRole('main')).getAllByRole('link');
    const named = links.filter((link) => (link.getAttribute('href') ?? '') in PAGE_NAMES);
    expect(named.length).toBeGreaterThan(12);
    for (const link of named) {
      const to = link.getAttribute('href') as keyof typeof PAGE_NAMES;
      expect(PAGE_NAMES[to], to).toContain(link.textContent);
    }
  });
});
