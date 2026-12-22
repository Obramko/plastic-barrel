import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { activateLocale } from '../i18n/i18n.ts';
import { fakeFetch, me, TEST_NOW } from '../test/fixtures.ts';
import { App } from './App.tsx';
import { helpHref } from './HelpLink.tsx';
import { helpPageOf, PAGE_HELP } from './pageHelp.ts';

// Paths as strings: under jsdom, URL objects are not the ones node:fs accepts.
const DOCS = join(dirname(fileURLToPath(import.meta.url)), '../../../../docs/user');

class SilentSocket {
  close() {}
}

describe('the documentation page of a page', () => {
  it('exists in both languages for every page of the map', () => {
    const pages = Object.values(PAGE_HELP).flatMap((help) =>
      typeof help === 'string' ? [help] : Object.values(help ?? {}),
    );
    expect(pages.length).toBeGreaterThan(0);
    for (const page of pages) {
      for (const language of ['en', 'uk']) {
        expect(existsSync(join(DOCS, language, `${page}.md`)), `${language}/${page}.md`).toBe(true);
      }
    }
  });

  it('goes by the tab where the tabs of a page have pages of their own', () => {
    expect(helpPageOf('/settings', {})).toBe('getting-started/first-sign-in');
    expect(helpPageOf('/settings', { tab: 'kiosks' })).toBe('daily-work/kiosk');
    expect(helpPageOf('/settings', { tab: 'power' })).toBeNull();
    expect(helpPageOf('/queues', {})).toBe('daily-work/queues');
  });

  it('is none for a page the documentation does not describe', () => {
    expect(helpPageOf('/more', {})).toBeNull();
    expect(helpPageOf('__root__', {})).toBeNull();
  });

  it('opens in the language the app is in', () => {
    expect(helpHref('en', 'daily-work/queues')).toBe('/docs/daily-work/queues');
    expect(helpHref('uk', 'daily-work/queues')).toBe('/docs/uk/daily-work/queues');
  });
});

describe('the "?" beside a page title', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await activateLocale('en');
  });

  function renderAt(path: string, language = 'en') {
    const fetch = fakeFetch((_method, asked) => {
      if (asked === '/api/auth/me')
        return { status: 200, body: me({ permissions: ['printers.view', 'orders.view'] }) };
      if (asked === '/api/settings') {
        const farm = { language, timeZone: 'UTC' };
        return { status: 200, body: { farm, mine: {}, effective: farm } };
      }
      return { status: 200, body: [] };
    });
    const history = createMemoryHistory({ initialEntries: [path] });
    render(<App fetch={fetch} clock={new FakeClock(TEST_NOW)} history={history} />);
  }

  it('opens the page about it in a new tab', async () => {
    renderAt('/orders');
    const link = await screen.findByRole('link', {
      name: 'Help on this page (opens in a new tab)',
    });
    expect(link).toHaveAttribute('href', '/docs/daily-work/orders');
    expect(link).toHaveAttribute('target', '_blank');
    expect(screen.getByRole('heading', { level: 1 })).toHaveAccessibleName('Orders');
  });

  it('opens it in Ukrainian for someone who reads the app in Ukrainian', async () => {
    await activateLocale('uk');
    renderAt('/orders', 'uk');
    const link = await screen.findByRole('link', { name: /Довідка про цю сторінку/ });
    expect(link).toHaveAttribute('href', '/docs/uk/daily-work/orders');
  });

  it('is not there on a page without one', async () => {
    renderAt('/more');
    await screen.findByRole('heading', { level: 1, name: 'Menu' });
    expect(screen.queryByRole('link', { name: /Help on this page/ })).toBeNull();
  });
});
