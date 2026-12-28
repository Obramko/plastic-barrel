import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeFetch, me, PRODUCTION_VIEWS } from '../test/fixtures.ts';
import { App } from './App.tsx';

// A page that belongs to another sits under it in the menu (owner, 26 November): printer condition
// and printer models under Printers and places, the print schedule under the calendar.

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

function renderAt(path: string, permissions: string[], answers: Record<string, unknown> = {}) {
  const fetch = fakeFetch((_method, path) => {
    if (path in answers) return { status: 200, body: answers[path] };
    if (path === '/api/auth/me') return { status: 200, body: me({ permissions }) };
    if (path === '/api/printers' || path === '/api/places') return { status: 200, body: [] };
    return { status: 404, body: { error: 'Not here' } };
  });
  render(<App fetch={fetch} history={createMemoryHistory({ initialEntries: [path] })} />);
}

const ADMIN = [
  'printers.view',
  'printers.manage',
  'presence.view',
  'notifications.view',
  ...PRODUCTION_VIEWS,
];

const menu = () => screen.getByRole('complementary', { name: 'Main menu' });
const hrefs = (element: HTMLElement) =>
  within(element)
    .getAllByRole('link')
    .map((link) => link.getAttribute('href'));

describe('pages under other pages in the menu', () => {
  beforeEach(() => vi.stubGlobal('WebSocket', SilentSocket));
  afterEach(() => vi.unstubAllGlobals());

  it('puts the print schedule under the calendar, and condition and models under Printers and places', async () => {
    renderAt('/', ADMIN);
    await screen.findByRole('heading', { name: 'Farm' });
    const sections = within(menu()).getByRole('navigation', { name: 'Sections' });
    expect(hrefs(sections)).toEqual(['/', '/notifications', '/calendar', '/print-schedule']);
    expect(hrefs(within(sections).getByRole('list', { name: 'Calendar' }))).toEqual([
      '/print-schedule',
    ]);
    const setup = within(menu()).getByRole('navigation', { name: 'Setup' });
    expect(hrefs(setup)).toEqual(['/farm/edit', '/condition', '/printer-models']);
    expect(hrefs(within(setup).getByRole('list', { name: 'Printers and places' }))).toEqual([
      '/condition',
      '/printer-models',
    ]);
  });

  it('marks the page under another as current, not the one above it', async () => {
    renderAt('/condition', ADMIN);
    await screen.findByRole('complementary', { name: 'Main menu' });
    const condition = await within(menu()).findByRole('link', { name: 'Printer condition' });
    expect(condition).toHaveAttribute('aria-current', 'page');
    expect(within(menu()).getByRole('link', { name: 'Printers and places' })).not.toHaveAttribute(
      'aria-current',
    );
  });

  it('without the page above, the pages under it stand in its place', async () => {
    // An operator sees printer condition but may not arrange printers; a person without the
    // calendar still sees the print schedule.
    renderAt('/', ['printers.view', 'files.upload', ...PRODUCTION_VIEWS]);
    await screen.findByRole('heading', { name: 'Farm' });
    const sections = within(menu()).getByRole('navigation', { name: 'Sections' });
    expect(hrefs(sections)).toEqual(['/', '/print-schedule']);
    const setup = within(menu()).getByRole('navigation', { name: 'Setup' });
    expect(hrefs(setup)).toEqual(['/condition', '/printer-models']);
    expect(within(menu()).queryByRole('list')).toBeNull();
  });

  it('lists the same tree on the phone’s More page', async () => {
    renderAt('/more', ADMIN);
    expect(await screen.findByRole('heading', { level: 1, name: 'Menu' })).toBeInTheDocument();
    const main = screen.getByRole('main');
    expect(hrefs(within(main).getByRole('list', { name: 'Calendar' }))).toEqual([
      '/print-schedule',
    ]);
    const setup = within(main).getByRole('navigation', { name: 'Setup' });
    expect(hrefs(setup)).toEqual(['/farm/edit', '/condition', '/printer-models']);
    expect(hrefs(within(setup).getByRole('list', { name: 'Printers and places' }))).toEqual([
      '/condition',
      '/printer-models',
    ]);
  });

  it('marks More on a phone while a page under another is open', async () => {
    renderAt('/print-schedule', ADMIN);
    const bottom = (await screen.findAllByRole('navigation', { name: 'Sections' })).at(
      -1,
    ) as HTMLElement;
    expect(within(bottom).getByRole('link', { name: 'More' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });
});

describe('a closed group in the menu', () => {
  beforeEach(() => vi.stubGlobal('WebSocket', SilentSocket));
  afterEach(() => vi.unstubAllGlobals());

  const linker = [...ADMIN, 'filaments.map', 'files.confirm'];
  const unlinked = [
    { id: 'fp1', name: 'Tabby PETG 20 December', plates: 2 },
    { id: 'fp2', name: 'Whiskers PLA', plates: 1 },
  ];
  const answers = { '/api/filament-profiles/unlinked': unlinked };
  const catalog = () => within(menu()).getByRole('button', { name: /^Catalog/ });

  it('shows that a page inside it has a badge, and leaves it to the page once open', async () => {
    renderAt('/', linker, answers);
    await screen.findByRole('heading', { name: 'Farm' });
    await waitFor(() =>
      expect(catalog()).toHaveAccessibleName('Catalog, 2 filament profiles without filaments'),
    );
    await userEvent.click(catalog());
    expect(catalog()).toHaveAccessibleName('Catalog');
    expect(
      within(menu()).getByRole('link', {
        name: 'Filaments, 2 filament profiles without filaments',
      }),
    ).toHaveTextContent('2');
  });

  it('shows nothing while the pages inside have nothing', async () => {
    renderAt('/', linker, { '/api/filament-profiles/unlinked': [] });
    await screen.findByRole('heading', { name: 'Farm' });
    expect(catalog()).toHaveAccessibleName('Catalog');
  });

  it('shows no filament profiles to a person who may not link filaments', async () => {
    renderAt('/', ADMIN, answers);
    await screen.findByRole('heading', { name: 'Farm' });
    expect(catalog()).toHaveAccessibleName('Catalog');
  });

  it('is told by More on a phone, which hides every such page', async () => {
    renderAt('/', linker, answers);
    const bottom = (await screen.findAllByRole('navigation', { name: 'Sections' })).at(
      -1,
    ) as HTMLElement;
    await waitFor(() =>
      expect(within(bottom).getByRole('link', { name: /More/ })).toHaveAccessibleName(
        /2 filament profiles without filaments/,
      ),
    );
  });
});

describe('help in the menu', () => {
  beforeEach(() => vi.stubGlobal('WebSocket', SilentSocket));
  afterEach(() => vi.unstubAllGlobals());

  it('opens the docs site in a new tab from the sidebar', async () => {
    renderAt('/', ['printers.view']);
    await screen.findByRole('heading', { name: 'Farm' });
    const help = within(menu()).getByRole('link', { name: /^Help/ });
    expect(help).toHaveAttribute('href', '/docs/');
    expect(help).toHaveAttribute('target', '_blank');
    expect(help).toHaveAccessibleName('Help (opens in a new tab)');
  });

  it('lists help on the phone’s More page too', async () => {
    renderAt('/more', ADMIN);
    await screen.findByRole('heading', { level: 1, name: 'Menu' });
    const help = within(screen.getByRole('main')).getByRole('link', { name: /^Help/ });
    expect(help).toHaveAttribute('href', '/docs/');
  });
});
