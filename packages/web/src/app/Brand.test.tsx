import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_SETTINGS, FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeFetch, me, printer, printing, TEST_NOW } from '../test/fixtures.ts';
import { renderInApp } from '../test/render.tsx';
import { App } from './App.tsx';
import { Brand } from './Brand.tsx';

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

/** A signed-in farm with one printer (or several) and the given Animations value. */
function serve({
  printers = [printer()],
  animations = 'on',
}: {
  printers?: ReturnType<typeof printer>[];
  animations?: 'on' | 'off';
} = {}) {
  const settings = { ...DEFAULT_SETTINGS, animations };
  return fakeFetch((_method, path) => {
    if (path === '/api/auth/me') {
      return { status: 200, body: me({ permissions: ['printers.view'] }) };
    }
    if (path === '/api/settings') {
      return { status: 200, body: { farm: settings, mine: {}, effective: settings } };
    }
    if (path === '/api/printers') return { status: 200, body: printers };
    if (path === '/api/places' || path === '/api/notifications') {
      return { status: 200, body: [] };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

/** Nobody is signed in: the sign-in page shows its logo. */
function signedOut() {
  return fakeFetch((_method, path) =>
    path === '/api/auth/me'
      ? { status: 401, body: { error: 'Authentication required' } }
      : { status: 404, body: { error: 'Not found' } },
  );
}

function renderAt(path: string, fetch: typeof globalThis.fetch) {
  render(<App fetch={fetch} history={createMemoryHistory({ initialEntries: [path] })} />);
}

/** Answers the reduced-motion query as the system would, and no other media query. */
function stubReducedMotion(reduce: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: reduce && query === '(prefers-reduced-motion: reduce)',
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
}

function sidebarLogo(): HTMLElement {
  const sidebar = screen.getByRole('complementary', { name: 'Main menu' });
  return within(sidebar).getByRole('img', { name: 'Plastic Barrel' });
}

describe('the logo', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.documentElement.classList.remove('motion-off');
  });

  it('loops on the sign-in page', async () => {
    renderAt('/', signedOut());
    const logo = await screen.findByRole('img', { name: 'Plastic Barrel' });
    expect(logo).toHaveAttribute('data-animate', 'loop');
    expect(logo).toHaveClass('is-running');
    expect(document.documentElement).not.toHaveClass('motion-off');
  });

  it('plays in the sidebar only while a printer prints', async () => {
    renderAt('/', serve({ printers: [printing()] }));
    await waitFor(() => expect(sidebarLogo()).toHaveClass('is-running'));
    expect(sidebarLogo()).toHaveAttribute('data-animate', 'printing');
  });

  it('stands still in the sidebar while every printer is idle', async () => {
    renderAt('/', serve({ printers: [printer()] }));
    await screen.findAllByText('Mittens');
    expect(sidebarLogo()).toHaveAttribute('data-animate', 'printing');
    expect(sidebarLogo()).not.toHaveClass('is-running');
  });

  it('shows the still logo when animations are off, and marks the page', async () => {
    renderAt('/', serve({ printers: [printing()], animations: 'off' }));
    await waitFor(() => expect(document.documentElement).toHaveClass('motion-off'));
    expect(sidebarLogo()).not.toHaveClass('is-running');
  });

  it('shows the still logo when the system asks for less motion', async () => {
    stubReducedMotion(true);
    renderAt('/', serve({ printers: [printing()] }));
    await waitFor(() => expect(document.documentElement).toHaveClass('motion-off'));
    expect(sidebarLogo()).not.toHaveClass('is-running');
  });

  it('keeps the sign-in logo still under reduced motion', async () => {
    stubReducedMotion(true);
    renderAt('/', signedOut());
    const logo = await screen.findByRole('img', { name: 'Plastic Barrel' });
    expect(logo).not.toHaveClass('is-running');
    expect(document.documentElement).toHaveClass('motion-off');
  });

  it('keeps its name and hides the nozzle from assistive technology', async () => {
    renderAt('/', signedOut());
    const logo = await screen.findByRole('img', { name: 'Plastic Barrel' });
    expect(logo).toHaveAttribute('aria-label', 'Plastic Barrel');
    expect(logo.querySelector('.logo-nozzle')).toHaveAttribute('aria-hidden', 'true');
  });

  it('prints its layer inside a clip of its own, also with two logos on a page', async () => {
    const { container } = renderInApp(
      <>
        <Brand height={20} />
        <Brand height={80} />
      </>,
      { fetch: signedOut(), clock: new FakeClock(TEST_NOW) },
    );
    await screen.findAllByRole('img', { name: 'Plastic Barrel' });
    const clips = [...container.querySelectorAll('clipPath')].map(({ id }) => id);
    expect(new Set(clips).size).toBe(2);
    const used = [...container.querySelectorAll('.logo-print')].map((layer) =>
      layer.getAttribute('clip-path'),
    );
    expect(used).toEqual(clips.map((id) => `url(#${id})`));
  });

  // It runs on every open page while a printer prints, so it must not lay the page out each frame.
  it('animates only what the browser moves without layout', () => {
    const css = readFileSync(join(import.meta.dirname, '../styles/app.css'), 'utf8');
    const frames = [...css.matchAll(/@keyframes logo-[\w-]+ \{([\s\S]*?)\n\}/g)].map(
      ([, body]) => body,
    );
    expect(frames.length).toBeGreaterThan(0);
    const animated = frames.flatMap((body) =>
      [...(body ?? '').matchAll(/^\s+([\w-]+):/gm)].map(([, property]) => property),
    );
    expect(new Set(animated)).toEqual(new Set(['opacity', 'transform']));
  });
});
