import { DEFAULT_SETTINGS, FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import type { Me } from '../../app/api.ts';
import { activateLocale } from '../../i18n/i18n.ts';
import { fakeFetch, me, TEST_NOW } from '../../test/fixtures.ts';

const clock = new FakeClock(TEST_NOW);

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const admin = me({
  username: 'tom',
  roles: ['admin'],
  permissions: ['printers.view', 'settings.manage', 'tokens.own'],
});

const DEFAULT_ORDER = ['check', 'clear', 'load_filament', 'paused', 'overrun'];

function serve({
  user = admin,
  farm: farmChanges = {},
  mine: initialMine = {},
}: {
  user?: Me;
  farm?: Record<string, unknown>;
  mine?: Record<string, unknown>;
} = {}) {
  let farm: Record<string, unknown> = { ...DEFAULT_SETTINGS, ...farmChanges };
  let mine: Record<string, unknown> = { ...initialMine };
  const settings = () => ({ farm, mine, effective: { ...farm, ...mine } });
  return fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/settings') return { status: 200, body: settings() };
    if (method === 'PUT' && path.startsWith('/api/settings/')) {
      const changes = body as Record<string, unknown>;
      if (path === '/api/settings/farm') farm = { ...farm, ...changes };
      else {
        mine = { ...mine, ...changes };
        for (const [key, value] of Object.entries(changes)) if (value === null) delete mine[key];
      }
      return { status: 200, body: settings() };
    }
    if (path === '/api/notifications') return { status: 200, body: [] };
    if (path === '/api/printers' || path === '/api/places') return { status: 200, body: [] };
    return { status: 404, body: { error: 'Not found' } };
  });
}

function renderAt(path: string, fetch: typeof globalThis.fetch) {
  render(
    <App fetch={fetch} clock={clock} history={createMemoryHistory({ initialEntries: [path] })} />,
  );
}

async function groupOrder() {
  return screen.findByRole('grid', { name: 'Order of the “Needs you” groups' });
}

function rows(list: HTMLElement): string[] {
  return within(list)
    .getAllByRole('row')
    .map((row) => row.getAttribute('data-group') ?? '');
}

function rowOf(list: HTMLElement, group: string): HTMLElement {
  const row = within(list)
    .getAllByRole('row')
    .find((candidate) => candidate.getAttribute('data-group') === group);
  if (row === undefined) throw new Error(`no row for ${group}`);
  return row;
}

/** jsdom does no layout: each row gets its own 48 px band, so that a drop can be aimed at a row. */
function laidOut(list: HTMLElement) {
  within(list)
    .getAllByRole('row')
    .forEach((row, index) => {
      const top = index * 48;
      vi.spyOn(row, 'getBoundingClientRect').mockReturnValue({
        x: 0,
        y: top,
        top,
        bottom: top + 48,
        left: 0,
        right: 400,
        width: 400,
        height: 48,
        toJSON() {},
      } as DOMRect);
    });
}

/** jsdom has no DataTransfer: this one keeps what a drag puts on it, the way a browser does. */
function fakeDataTransfer() {
  const entries = new Map<string, string>();
  return {
    dropEffect: 'none',
    effectAllowed: 'all',
    files: [],
    items: {
      add(data: string, type: string) {
        entries.set(type, data);
      },
      [Symbol.iterator]() {
        return [...entries.keys()].map((type) => ({ kind: 'string', type }))[Symbol.iterator]();
      },
    },
    get types() {
      return [...entries.keys()];
    },
    getData: (type: string) => entries.get(type) ?? '',
    setData: (type: string, data: string) => void entries.set(type, data),
    clearData: () => entries.clear(),
    setDragImage() {},
  };
}

/** A native drag event at a height on the screen; jsdom has no DragEvent, so the position is set by hand. */
function dragOver(
  type: 'dragEnter' | 'dragOver' | 'drop',
  node: HTMLElement,
  dataTransfer: ReturnType<typeof fakeDataTransfer>,
  clientY: number,
) {
  const event = createEvent[type](node, { dataTransfer });
  Object.defineProperties(event, { clientX: { value: 10 }, clientY: { value: clientY } });
  fireEvent(node, event);
}

describe('personalisation: the order of the Needs you groups', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('puts personalisation in its own tab of the farm settings, which the address names', async () => {
    renderAt('/settings?tab=personalisation', serve());
    const tabs = await screen.findByRole('tablist', { name: 'Farm settings' });
    expect(
      within(tabs)
        .getAllByRole('tab')
        .map((tab) => tab.textContent),
    ).toEqual([
      'General',
      'Maintenance',
      'Personalisation',
      'Locations',
      'Scheduler',
      'Power',
      'External services',
      'Files',
    ]);
    expect(within(tabs).getByRole('tab', { name: 'Personalisation' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(await groupOrder()).toBeInTheDocument();
  });

  it('moves a group with its arrow buttons and saves the order for the farm', async () => {
    const fetch = serve();
    renderAt('/settings?tab=personalisation', fetch);
    const user = userEvent.setup();
    const list = await groupOrder();
    expect(rows(list)).toEqual(DEFAULT_ORDER);
    expect(within(list).getByRole('button', { name: 'Move Check up' })).toBeDisabled();
    expect(within(list).getByRole('button', { name: 'Move Past estimate down' })).toBeDisabled();

    await user.click(within(list).getByRole('button', { name: 'Move Clear the plate up' }));
    expect(rows(list)).toEqual(['clear', 'check', 'load_filament', 'paused', 'overrun']);
    await user.click(screen.getByRole('button', { name: 'Save farm settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { attentionGroupOrder: ['clear', 'check', 'load_filament', 'paused', 'overrun'] },
      }),
    );
  });

  it('drags a group from the keyboard to a new place, and saves that order for the farm', async () => {
    const fetch = serve();
    renderAt('/settings?tab=personalisation', fetch);
    const user = userEvent.setup();
    const list = await groupOrder();
    within(rowOf(list, 'check')).getByRole('button', { name: 'Drag Check' }).focus();

    await user.keyboard('{Enter}');
    await user.keyboard('{ArrowDown}{ArrowDown}');
    await user.keyboard('{Enter}');
    expect(rows(list)).toEqual(['clear', 'load_filament', 'check', 'paused', 'overrun']);

    await user.click(screen.getByRole('button', { name: 'Save farm settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { attentionGroupOrder: ['clear', 'load_filament', 'check', 'paused', 'overrun'] },
      }),
    );
  });

  it('drags a group with a pointer to the place it is dropped, and saves that order for the farm', async () => {
    const fetch = serve();
    renderAt('/settings?tab=personalisation', fetch);
    const user = userEvent.setup();
    const list = await groupOrder();
    laidOut(list);
    const dataTransfer = fakeDataTransfer();
    const check = rowOf(list, 'check');
    const loadFilament = rowOf(list, 'load_filament');

    fireEvent.dragStart(check, { dataTransfer });
    // The lower half of Load filament: the drop goes after it.
    dragOver('dragEnter', loadFilament, dataTransfer, 130);
    dragOver('dragOver', loadFilament, dataTransfer, 130);
    dragOver('drop', loadFilament, dataTransfer, 130);
    fireEvent.dragEnd(check, { dataTransfer });
    expect(rows(list)).toEqual(['clear', 'load_filament', 'check', 'paused', 'overrun']);

    await user.click(screen.getByRole('button', { name: 'Save farm settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { attentionGroupOrder: ['clear', 'load_filament', 'check', 'paused', 'overrun'] },
      }),
    );
  });

  it('gives every group a drag handle for a mouse, a finger or the keyboard', async () => {
    renderAt('/settings?tab=personalisation', serve());
    const list = await groupOrder();
    for (const row of within(list).getAllByRole('row')) {
      expect(within(row).getByRole('button', { name: /^Drag / })).toBeInTheDocument();
    }
  });

  it('follows the farm’s order on my account until I set my own, and goes back to it', async () => {
    const farmOrder = ['clear', 'check', 'load_filament', 'paused', 'overrun'];
    const fetch = serve({ farm: { attentionGroupOrder: farmOrder } });
    renderAt('/account?tab=personalisation', fetch);
    const user = userEvent.setup();
    const list = await groupOrder();
    expect(rows(list)).toEqual(farmOrder);
    const panel = screen.getByRole('tabpanel', { name: 'Personalisation' });
    expect(panel).toHaveTextContent(
      'Follows the farm: Clear the plate → Check → Load filament → Paused → Past estimate',
    );
    expect(within(panel).queryByRole('button', { name: 'Use the farm’s order' })).toBeNull();

    await user.click(within(list).getByRole('button', { name: 'Move Paused up' }));
    await user.click(within(panel).getByRole('button', { name: 'Save my settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/mine',
        body: { attentionGroupOrder: ['clear', 'check', 'paused', 'load_filament', 'overrun'] },
      }),
    );
    expect(await within(panel).findByText(/^The farm’s value: /)).toBeInTheDocument();

    await user.click(within(panel).getByRole('button', { name: 'Use the farm’s order' }));
    expect(rows(list)).toEqual(farmOrder);
    await user.click(within(panel).getByRole('button', { name: 'Save my settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/mine',
        body: { attentionGroupOrder: null },
      }),
    );
  });

  it('names the tab and the setting in Ukrainian', async () => {
    renderAt('/account?tab=personalisation', serve({ farm: { language: 'uk' } }));
    expect(await screen.findByRole('tab', { name: 'Персоналізація' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(
      await screen.findByRole('grid', { name: 'Порядок груп «Потребують вас»' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Перемістити «Зняти друк» вище' })).toBeEnabled();
  });
});

describe('personalisation: how the farm page shows printers', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sets the farm’s style and open places for a computer and a phone apart', async () => {
    const fetch = serve();
    renderAt('/settings?tab=personalisation', fetch);
    const user = userEvent.setup();
    const computer = await screen.findByRole('radiogroup', { name: 'On a computer' });
    const phone = screen.getByRole('radiogroup', { name: 'On a phone' });
    expect(
      within(computer)
        .getAllByRole('radio')
        .map(
          (radio) =>
            document.getElementById(radio.getAttribute('aria-labelledby') ?? '')?.textContent,
        ),
    ).toEqual([
      'Cards',
      'Large cards',
      'Small cards',
      'Table by place',
      'One table',
      'Tall table',
      'Cameras',
    ]);
    expect(within(computer).getByRole('radio', { name: 'Cards' })).toBeChecked();
    expect(within(phone).getByRole('radio', { name: 'Cards' })).toBeChecked();
    expect(
      within(computer).getByRole('radio', { name: 'Small cards' }),
    ).toHaveAccessibleDescription('Places as furniture, a name and an icon; for big farms');
    const places = screen.getAllByRole('button', { name: /Places/ });
    expect(places.map((button) => button.textContent)).toEqual(['All open', 'All closed']);

    await user.click(within(computer).getByRole('radio', { name: 'Large cards' }));
    await user.click(places[0] as HTMLElement);
    await user.click(await screen.findByRole('option', { name: 'First one open' }));
    await user.click(screen.getByRole('button', { name: 'Save farm settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { displayStyleComputer: 'large', displayPlacesComputer: 'first' },
      }),
    );
  });

  it('says one table has no places to fold instead of asking which start open', async () => {
    renderAt('/settings?tab=personalisation', serve());
    const user = userEvent.setup();
    const phone = await screen.findByRole('radiogroup', { name: 'On a phone' });
    await user.click(within(phone).getByRole('radio', { name: 'One table' }));
    expect(screen.getAllByRole('button', { name: /Places/ })).toHaveLength(1);
    expect(
      screen.getByText('One table has no places to fold: it is always shown in full.'),
    ).toBeInTheDocument();
  });

  it('shows the farm’s display on my account and goes back to it', async () => {
    const fetch = serve({ mine: { displayStyleComputer: 'small' } });
    renderAt('/account?tab=personalisation', fetch);
    const user = userEvent.setup();
    const panel = await screen.findByRole('tabpanel', { name: 'Personalisation' });
    const computer = await within(panel).findByRole('radiogroup', { name: 'On a computer' });
    expect(within(computer).getByRole('radio', { name: 'Small cards' })).toBeChecked();
    expect(panel).toHaveTextContent('The farm’s value: Cards, all open');
    expect(panel).toHaveTextContent('Follows the farm: Cards, all closed');
    const resets = within(panel).getAllByRole('button', { name: 'Use the farm’s display' });
    expect(resets).toHaveLength(1);
    await user.click(resets[0] as HTMLElement);
    expect(within(computer).getByRole('radio', { name: 'Cards' })).toBeChecked();
    await user.click(within(panel).getByRole('button', { name: 'Save my settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/mine',
        body: { displayStyleComputer: null },
      }),
    );
  });

  it('names the display settings in Ukrainian', async () => {
    renderAt('/settings?tab=personalisation', serve({ farm: { language: 'uk' } }));
    expect(await screen.findByRole('radiogroup', { name: 'На комп’ютері' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Показувати принтери як' })).toBeInTheDocument();
    expect(screen.getAllByRole('radio', { name: 'Таблиця за місцями' })).toHaveLength(2);
  });
});

describe('personalisation: the logo animation', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('turns the animations off for the farm', async () => {
    const fetch = serve();
    renderAt('/settings?tab=personalisation', fetch);
    const user = userEvent.setup();
    const animations = await screen.findByRole('radiogroup', { name: 'Animations' });
    expect(within(animations).getByRole('radio', { name: 'On' })).toBeChecked();
    await user.click(within(animations).getByRole('radio', { name: 'Off' }));
    await user.click(screen.getByRole('button', { name: 'Save farm settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { animations: 'off' },
      }),
    );
  });

  it('lets a person set their own animations, and goes back to the farm’s', async () => {
    const fetch = serve({ farm: { animations: 'off' } });
    renderAt('/account?tab=personalisation', fetch);
    const user = userEvent.setup();
    const panel = await screen.findByRole('tabpanel', { name: 'Personalisation' });
    const animations = await within(panel).findByRole('radiogroup', { name: 'Animations' });
    expect(within(animations).getByRole('radio', { name: 'Off' })).toBeChecked();
    expect(panel).toHaveTextContent('Follows the farm: Off');

    await user.click(within(animations).getByRole('radio', { name: 'On' }));
    await user.click(within(panel).getByRole('button', { name: 'Save my settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/mine',
        body: { animations: 'on' },
      }),
    );
    await user.click(
      await within(panel).findByRole('button', { name: 'Use the farm’s animations' }),
    );
    expect(within(animations).getByRole('radio', { name: 'Off' })).toBeChecked();
    await user.click(within(panel).getByRole('button', { name: 'Save my settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/mine',
        body: { animations: null },
      }),
    );
  });
  it('shows the tab badge setting to someone with printers.view, on by default', async () => {
    renderAt('/settings?tab=personalisation', serve());
    const badge = await screen.findByRole('radiogroup', { name: 'Badge on the tab icon' });
    expect(within(badge).getByRole('radio', { name: 'On' })).toBeChecked();
    expect(
      screen.getByText('Shows a dot on the tab icon when the farm needs you.'),
    ).toBeInTheDocument();
  });

  it('hides the tab badge setting from someone without printers.view', async () => {
    const limited = me({ username: 'tom', permissions: ['settings.manage', 'tokens.own'] });
    renderAt('/settings?tab=personalisation', serve({ user: limited }));
    await screen.findByRole('radiogroup', { name: 'Animations' });
    expect(screen.queryByRole('radiogroup', { name: 'Badge on the tab icon' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'What is this icon?' })).toBeNull();
  });

  it('lets a person turn their tab badge off, and go back to the farm’s', async () => {
    const fetch = serve();
    renderAt('/account?tab=personalisation', fetch);
    const user = userEvent.setup();
    const panel = await screen.findByRole('tabpanel', { name: 'Personalisation' });
    const badge = await within(panel).findByRole('radiogroup', { name: 'Badge on the tab icon' });
    await user.click(within(badge).getByRole('radio', { name: 'Off' }));
    await user.click(within(panel).getByRole('button', { name: 'Save my settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/mine',
        body: { tabBadge: 'off' },
      }),
    );
    await user.click(await within(panel).findByRole('button', { name: 'Use the farm’s badge' }));
    expect(within(badge).getByRole('radio', { name: 'On' })).toBeChecked();
    await user.click(within(panel).getByRole('button', { name: 'Save my settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/mine',
        body: { tabBadge: null },
      }),
    );
  });

  it('turns the tab badge off for the farm', async () => {
    const fetch = serve();
    renderAt('/settings?tab=personalisation', fetch);
    const user = userEvent.setup();
    const badge = await screen.findByRole('radiogroup', { name: 'Badge on the tab icon' });
    await user.click(within(badge).getByRole('radio', { name: 'Off' }));
    await user.click(screen.getByRole('button', { name: 'Save farm settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { tabBadge: 'off' },
      }),
    );
  });
});

describe('personalisation: search results', () => {
  beforeEach(() => vi.stubGlobal('WebSocket', SilentSocket));
  afterEach(() => vi.unstubAllGlobals());

  it('lets a person see one list, and go back to the farm’s way', async () => {
    const fetch = serve();
    renderAt('/account?tab=personalisation', fetch);
    const user = userEvent.setup();
    const panel = await screen.findByRole('tabpanel', { name: 'Personalisation' });
    const results = await within(panel).findByRole('radiogroup', { name: 'Search results' });
    expect(within(results).getByRole('radio', { name: 'By section' })).toBeChecked();
    await user.click(within(results).getByRole('radio', { name: 'One list' }));
    await user.click(within(panel).getByRole('button', { name: 'Save my settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/mine',
        body: { searchResults: 'list' },
      }),
    );
    await user.click(
      await within(panel).findByRole('button', { name: 'Use the farm’s search results' }),
    );
    expect(within(results).getByRole('radio', { name: 'By section' })).toBeChecked();
  });
});

describe('personalisation: the walk-through', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    activateLocale('en');
  });

  async function saved(fetch: ReturnType<typeof serve>, layer: string, body: unknown) {
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({ method: 'PUT', path: `/api/settings/${layer}`, body }),
    );
  }

  it('the farm sets where the walk-through buttons sit on each device', async () => {
    const fetch = serve();
    renderAt('/settings?tab=personalisation', fetch);
    const user = userEvent.setup();
    const panel = await screen.findByRole('tabpanel', { name: 'Personalisation' });
    const phone = await within(panel).findByRole('group', { name: 'On a phone' });
    await user.click(within(phone).getByRole('radio', { name: 'Above the camera' }));
    await user.click(within(panel).getByRole('button', { name: 'Save farm settings' }));
    await saved(fetch, 'farm', { walkButtonsPhone: 'above' });
  });

  it('a person sets the slideshow interval and goes back to the farm’s', async () => {
    const fetch = serve();
    renderAt('/account?tab=personalisation', fetch);
    const user = userEvent.setup();
    const panel = await screen.findByRole('tabpanel', { name: 'Personalisation' });
    const field = await within(panel).findByRole('textbox', { name: 'Seconds per printer' });
    await user.clear(field);
    await user.type(field, '20');
    await user.tab();
    await user.click(within(panel).getByRole('button', { name: 'Save my settings' }));
    await saved(fetch, 'mine', { walkIntervalS: 20 });
    await user.click(await within(panel).findByRole('button', { name: 'Use the farm’s interval' }));
    await user.click(within(panel).getByRole('button', { name: 'Save my settings' }));
    await saved(fetch, 'mine', { walkIntervalS: null });
  });

  it('the interval stays within 3 and 120 seconds', async () => {
    renderAt('/account?tab=personalisation', serve());
    const user = userEvent.setup();
    const field = await screen.findByRole('textbox', { name: 'Seconds per printer' });
    await user.clear(field);
    await user.type(field, '500');
    await user.tab();
    expect(field).toHaveValue('120');
  });

  it('a person chooses how many neighbours to light', async () => {
    const fetch = serve();
    renderAt('/account?tab=personalisation', fetch);
    const user = userEvent.setup();
    const panel = await screen.findByRole('tabpanel', { name: 'Personalisation' });
    const group = await within(panel).findByRole('radiogroup', { name: 'Light the neighbours' });
    await user.click(within(group).getByRole('radio', { name: '2 on each side' }));
    await user.click(within(panel).getByRole('button', { name: 'Save my settings' }));
    await saved(fetch, 'mine', { walkLightAhead: 2 });
    await user.click(within(group).getByRole('radio', { name: 'Off' }));
    await user.click(within(panel).getByRole('button', { name: 'Save my settings' }));
    await saved(fetch, 'mine', { walkLightAhead: 0 });
  });

  it('the walk-through rows show only to people who see printers', async () => {
    const user = me({ permissions: ['tokens.own'] });
    renderAt('/account?tab=personalisation', serve({ user }));
    await screen.findByRole('radiogroup', { name: 'Animations' });
    expect(screen.queryByRole('heading', { name: 'Walk-through' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Slideshow interval' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Light the neighbours' })).toBeNull();
  });

  it('reads in Ukrainian', async () => {
    renderAt('/account?tab=personalisation', serve({ farm: { language: 'uk' } }));
    expect(await screen.findByRole('heading', { name: 'Обхід принтерів' })).toBeInTheDocument();
    expect(screen.getAllByRole('radio', { name: 'Під камерою' }).length).toBe(2);
  });
});
