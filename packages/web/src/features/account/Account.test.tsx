import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import { fakeFetch, me } from '../../test/fixtures.ts';

const clock = new FakeClock(new Date('2026-10-26T23:43:00Z'));

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const whiskers = me({
  permissions: ['notifications.view', 'printers.operate', 'printers.view', 'tokens.own'],
});

const shelfDisplay = {
  id: '00000000-0000-4000-8000-0000000000d1',
  name: 'shelf-display',
  permissions: ['printers.view'],
  createdAt: '2026-10-25T10:00:00.000Z',
  lastUsedAt: null,
};

const chat = {
  channel: 'telegram',
  address: '505',
  userId: whiskers.id,
  username: 'whiskers',
  locale: 'uk',
  createdAt: '2026-10-25T09:00:00.000Z',
};

interface Options {
  codeStatus?: number;
  /** The signed-in user's language override; none by default. */
  language?: 'en' | 'uk';
}

const FARM_SETTINGS = {
  language: 'en',
  timeZone: 'UTC',
  visitToleranceMin: 20,
  visitIntervalMin: 0,
  telegramGroupS: 30,
} as const;

function serve({ codeStatus = 201, language }: Options = {}) {
  let tokens = [shelfDisplay];
  let links = [chat];
  let mine: { language?: string } = language === undefined ? {} : { language };
  const settings = () => ({
    farm: FARM_SETTINGS,
    mine,
    effective: { ...FARM_SETTINGS, ...mine },
  });
  return fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') return { status: 200, body: whiskers };
    if (path === '/api/settings') return { status: 200, body: settings() };
    if (path === '/api/settings/mine' && method === 'PUT') {
      mine = { ...mine, ...(body as object) };
      return { status: 200, body: settings() };
    }
    if (path === '/api/tokens' && method === 'GET') return { status: 200, body: tokens };
    if (path === '/api/tokens' && method === 'POST') {
      const { name, permissions } = body as { name: string; permissions: string[] };
      const created = {
        id: '00000000-0000-4000-8000-0000000000d2',
        name,
        permissions,
        createdAt: clock.now().toISOString(),
        lastUsedAt: null,
      };
      tokens = [...tokens, created];
      return { status: 201, body: { ...created, token: 'pbt_laser-mouse-secret' } };
    }
    if (method === 'DELETE' && path.startsWith('/api/tokens/')) {
      tokens = tokens.filter((token) => !path.endsWith(token.id));
      return { status: 204 };
    }
    if (path === '/api/channel-links/codes') {
      return codeStatus === 201
        ? { status: 201, body: { code: 'K7QM2XPA', expiresAt: '2026-10-26T23:53:00.000Z' } }
        : { status: codeStatus, body: { error: 'Create link codes from a signed-in session' } };
    }
    if (path === '/api/channel-links/mine' && method === 'GET') return { status: 200, body: links };
    if (method === 'DELETE' && path === '/api/channel-links/mine/telegram/505') {
      links = [];
      return { status: 204 };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

function renderAccount(fetch: typeof globalThis.fetch) {
  render(
    <App
      fetch={fetch}
      clock={clock}
      history={createMemoryHistory({ initialEntries: ['/account'] })}
    />,
  );
}

describe('account', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('speaks my language setting and saves a new choice as my override', async () => {
    const fetch = serve({ language: 'uk' });
    renderAccount(fetch);
    const user = userEvent.setup();

    await waitFor(() => expect(document.documentElement.lang).toBe('uk'));
    const form = await screen.findByRole('form', { name: 'Мої налаштування' });
    await user.click(within(form).getByRole('radio', { name: 'English' }));
    await user.click(within(form).getByRole('button', { name: 'Зберегти мої налаштування' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/mine',
        body: { language: 'en' },
      }),
    );
    expect(document.documentElement.lang).toBe('en');
    expect(await screen.findByRole('heading', { name: 'Your account' })).toBeInTheDocument();
  });

  it('shows a new token once and forgets it after closing', async () => {
    const fetch = serve();
    renderAccount(fetch);
    const user = userEvent.setup();

    const tokens = await screen.findByRole('region', { name: 'Access tokens' });
    await user.click(within(tokens).getByRole('button', { name: 'Create token' }));
    const dialog = await screen.findByRole('dialog', { name: 'Create token' });
    await user.type(within(dialog).getByLabelText('Name'), 'scratching-post');
    await user.click(within(dialog).getByRole('checkbox', { name: /printers\.view/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Create token' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: '/api/tokens',
        body: { name: 'scratching-post', permissions: ['printers.view'] },
      }),
    );
    const shown = await screen.findByRole('region', { name: 'Copy your new token now' });
    expect(shown).toHaveTextContent('pbt_laser-mouse-secret');
    await user.click(within(shown).getByRole('button', { name: 'Copy token' }));
    expect(await navigator.clipboard.readText()).toBe('pbt_laser-mouse-secret');

    await user.click(within(shown).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByText('pbt_laser-mouse-secret')).toBeNull());
    expect(within(tokens).getByText('scratching-post')).toBeInTheDocument();
  });

  it('offers only the permissions the user has', async () => {
    renderAccount(serve());
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Create token' }));
    const dialog = await screen.findByRole('dialog', { name: 'Create token' });
    expect(within(dialog).getAllByRole('checkbox')).toHaveLength(4);
    expect(within(dialog).queryByRole('checkbox', { name: /users\.manage/ })).toBeNull();
  });

  it('revokes a token after asking', async () => {
    const fetch = serve();
    renderAccount(fetch);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Revoke shelf-display' }));
    const dialog = await screen.findByRole('dialog', { name: 'Revoke shelf-display?' });
    await user.click(within(dialog).getByRole('button', { name: 'Revoke token' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'DELETE',
        path: `/api/tokens/${shelfDisplay.id}`,
        body: undefined,
      }),
    );
    await waitFor(() => expect(screen.queryByText('shelf-display')).toBeNull());
  });

  it('gets a Telegram link code with its expiry and copies the command', async () => {
    renderAccount(serve());
    const user = userEvent.setup();

    const telegram = await screen.findByRole('region', { name: 'Telegram' });
    await user.click(within(telegram).getByRole('button', { name: 'Get a link code' }));

    expect(await within(telegram).findByText('K7QM2XPA')).toBeInTheDocument();
    expect(telegram).toHaveTextContent('Send /link K7QM2XPA to the farm’s bot by 23:53.');
    await user.click(within(telegram).getByRole('button', { name: 'Copy the link command' }));
    expect(await navigator.clipboard.readText()).toBe('/link K7QM2XPA');
  });

  it('shows why the server refused a link code', async () => {
    renderAccount(serve({ codeStatus: 403 }));
    const user = userEvent.setup();

    const telegram = await screen.findByRole('region', { name: 'Telegram' });
    await user.click(within(telegram).getByRole('button', { name: 'Get a link code' }));
    expect(await within(telegram).findByRole('alert')).toHaveTextContent(
      'Create link codes from a signed-in session',
    );
  });

  it('unlinks a chat', async () => {
    const fetch = serve();
    renderAccount(fetch);
    const user = userEvent.setup();

    const telegram = await screen.findByRole('region', { name: 'Telegram' });
    expect(await within(telegram).findByText('Telegram chat 505')).toBeInTheDocument();
    expect(telegram).toHaveTextContent('Ukrainian');
    await user.click(within(telegram).getByRole('button', { name: 'Unlink Telegram chat 505' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'DELETE',
        path: '/api/channel-links/mine/telegram/505',
        body: undefined,
      }),
    );
    await waitFor(() => expect(within(telegram).queryByText('Telegram chat 505')).toBeNull());
  });
});
