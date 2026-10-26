import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { act, render, screen, waitFor, within } from '@testing-library/react';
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
  /** The Telegram bot's username, once the bot has reported it; unknown by default. */
  bot?: string;
  /** A different bot username waiting for an admin; none by default. */
  pendingBot?: { username: string; reportedBy: string; reportedAt: string };
  /** Signs in as someone who may change farm settings (`settings.manage`). */
  admin?: boolean;
}

const FARM_SETTINGS = {
  language: 'en',
  timeZone: 'UTC',
  visitToleranceMin: 20,
  visitIntervalMin: 0,
  telegramGroupS: 30,
} as const;

function serve({ codeStatus = 201, language, bot: reported, pendingBot, admin }: Options = {}) {
  let bot = reported;
  let pending = pendingBot ?? null;
  const signedIn =
    admin === true
      ? { ...whiskers, permissions: [...whiskers.permissions, 'settings.manage'] }
      : whiskers;
  let tokens = [shelfDisplay];
  let links = [chat];
  let mine: { language?: string } = language === undefined ? {} : { language };
  const settings = () => ({
    farm: FARM_SETTINGS,
    mine,
    effective: { ...FARM_SETTINGS, ...mine },
  });
  const fetch = fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') return { status: 200, body: signedIn };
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
    if (path === '/api/channel-links/telegram/bot' && method === 'GET') {
      return bot === undefined
        ? { status: 200, body: { username: null, reportedAt: null } }
        : { status: 200, body: { username: bot, reportedAt: '2026-10-26T20:00:00.000Z' } };
    }
    if (path === '/api/channel-links/telegram/bot/pending' && method === 'GET') {
      return { status: 200, body: pending };
    }
    if (path === '/api/channel-links/telegram/bot/accept' && method === 'POST') {
      bot = pending?.username;
      pending = null;
      return { status: 204 };
    }
    if (path === '/api/channel-links/telegram/bot/pending' && method === 'DELETE') {
      pending = null;
      return { status: 204 };
    }
    if (path === '/api/channel-links/telegram/bot' && method === 'DELETE') {
      bot = undefined;
      pending = null;
      return { status: 204 };
    }
    if (method === 'DELETE' && path === '/api/channel-links/mine/telegram/505') {
      links = [];
      return { status: 204 };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
  /** The bot redeems a code for the chat, as when someone scans the QR code and presses Start. */
  const scan = (address: string) => {
    links = [...links, { ...chat, address, createdAt: '2026-10-26T23:45:00.000Z' }];
  };
  return Object.assign(fetch, { scan });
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

  it('notices the chat linked with the code and puts the used code away', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const fetch = serve({ bot: 'cat_bot' });
      renderAccount(fetch);
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

      const telegram = await screen.findByRole('region', { name: 'Telegram' });
      expect(await within(telegram).findByText('Telegram chat 505')).toBeInTheDocument();
      await user.click(within(telegram).getByRole('button', { name: 'Get a link code' }));
      expect(await within(telegram).findByText('K7QM2XPA')).toBeInTheDocument();

      // The chat linked before the code does not count.
      await act(() => vi.advanceTimersByTimeAsync(3_500));
      expect(within(telegram).getByText('K7QM2XPA')).toBeInTheDocument();

      fetch.scan('606');
      await act(() => vi.advanceTimersByTimeAsync(3_500));
      expect(await within(telegram).findByRole('status')).toHaveTextContent(
        'Linked: Telegram chat 606',
      );
      expect(within(telegram).queryByText('K7QM2XPA')).toBeNull();
      expect(within(telegram).getByText('Telegram chat 606')).toBeInTheDocument();
      expect(within(telegram).getByRole('button', { name: 'Get a link code' })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops asking for the linked chats once the code is put away', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const fetch = serve();
      renderAccount(fetch);
      const telegram = await screen.findByRole('region', { name: 'Telegram' });
      expect(await within(telegram).findByText('Telegram chat 505')).toBeInTheDocument();
      const asked = () => fetch.calls.filter((c) => c.path === '/api/channel-links/mine').length;
      const before = asked();
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(asked()).toBe(before);
    } finally {
      vi.useRealTimers();
    }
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

  it('links to the bot with a QR code, then to a deep link that carries the code', async () => {
    renderAccount(serve({ bot: 'cat_bot' }));
    const user = userEvent.setup();

    const telegram = await screen.findByRole('region', { name: 'Telegram' });
    const botLink = await within(telegram).findByRole('link', { name: '@cat_bot' });
    expect(botLink).toHaveAttribute('href', 'https://t.me/cat_bot');
    expect(
      within(telegram).getByRole('img', { name: 'QR code of https://t.me/cat_bot' }),
    ).toBeInTheDocument();

    await user.click(within(telegram).getByRole('button', { name: 'Get a link code' }));
    const deepLink = 'https://t.me/cat_bot?start=K7QM2XPA';
    const open = await within(telegram).findByRole('link', { name: 'Open in Telegram' });
    expect(open).toHaveAttribute('href', deepLink);
    expect(
      within(telegram).getByRole('img', { name: `QR code of ${deepLink}` }),
    ).toBeInTheDocument();
    expect(
      within(telegram).queryByRole('img', { name: 'QR code of https://t.me/cat_bot' }),
    ).toBeNull();
    expect(telegram).toHaveTextContent(
      'Scan the QR code with your phone or open the link, then press Start in Telegram. ' +
        'Or send /link K7QM2XPA to @cat_bot by 23:53.',
    );
  });

  it('shows only the code and the /link command while the bot is unknown', async () => {
    renderAccount(serve());
    const user = userEvent.setup();

    const telegram = await screen.findByRole('region', { name: 'Telegram' });
    await user.click(within(telegram).getByRole('button', { name: 'Get a link code' }));
    expect(await within(telegram).findByText('K7QM2XPA')).toBeInTheDocument();
    expect(within(telegram).queryByRole('link')).toBeNull();
    expect(within(telegram).queryByRole('img')).toBeNull();
    expect(telegram).toHaveTextContent('Send /link K7QM2XPA to the farm’s bot by 23:53.');
  });

  it('explains the deep link in Ukrainian', async () => {
    renderAccount(serve({ bot: 'cat_bot', language: 'uk' }));
    const user = userEvent.setup();

    const telegram = await screen.findByRole('region', { name: 'Telegram' });
    expect(
      await within(telegram).findByRole('img', { name: 'QR-код посилання https://t.me/cat_bot' }),
    ).toBeInTheDocument();
    await user.click(within(telegram).getByRole('button', { name: 'Отримати код прив’язки' }));
    expect(
      await within(telegram).findByRole('link', { name: 'Відкрити в Telegram' }),
    ).toHaveAttribute('href', 'https://t.me/cat_bot?start=K7QM2XPA');
    expect(telegram).toHaveTextContent(
      'Відскануйте QR-код телефоном або відкрийте посилання, ' +
        'потім натисніть «Почати» в Telegram. ' +
        'Або надішліть /link K7QM2XPA боту @cat_bot до 23:53.',
    );
  });

  describe('a different bot username reported later', () => {
    const pendingBot = {
      username: 'mittens_bot',
      reportedBy: 'laser-mouse',
      reportedAt: '2026-10-26T23:40:00.000Z',
    };

    it('is shown to an admin, who accepts it', async () => {
      const fetch = serve({ bot: 'cat_bot', pendingBot, admin: true });
      renderAccount(fetch);
      const user = userEvent.setup();

      const telegram = await screen.findByRole('region', { name: 'Telegram' });
      const review = await within(telegram).findByRole('alert');
      expect(review).toHaveTextContent(
        'The bot reported a new username. Links point to @cat_bot. @mittens_bot was reported ' +
          'by laser-mouse on Oct 26 at 23:40 and is not used until you accept it.',
      );
      // Until then the page links to the stored bot.
      expect(within(telegram).getByRole('link', { name: '@cat_bot' })).toBeInTheDocument();

      await user.click(within(review).getByRole('button', { name: 'Use @mittens_bot' }));
      await waitFor(() =>
        expect(fetch.calls).toContainEqual({
          method: 'POST',
          path: '/api/channel-links/telegram/bot/accept',
          body: { username: 'mittens_bot' },
        }),
      );
      expect(await within(telegram).findByRole('link', { name: '@mittens_bot' })).toHaveAttribute(
        'href',
        'https://t.me/mittens_bot',
      );
      expect(within(telegram).queryByRole('alert')).toBeNull();
    });

    it('can be dismissed, keeping the bot in use', async () => {
      const fetch = serve({ bot: 'cat_bot', pendingBot, admin: true });
      renderAccount(fetch);
      const user = userEvent.setup();

      const telegram = await screen.findByRole('region', { name: 'Telegram' });
      const review = await within(telegram).findByRole('alert');
      await user.click(within(review).getByRole('button', { name: 'Keep @cat_bot' }));
      await waitFor(() => expect(within(telegram).queryByRole('alert')).toBeNull());
      expect(fetch.calls).toContainEqual({
        method: 'DELETE',
        path: '/api/channel-links/telegram/bot/pending',
        body: undefined,
      });
      expect(within(telegram).getByRole('link', { name: '@cat_bot' })).toBeInTheDocument();
    });

    it('lets an admin clear the bot', async () => {
      const fetch = serve({ bot: 'cat_bot', pendingBot, admin: true });
      renderAccount(fetch);
      const user = userEvent.setup();

      const telegram = await screen.findByRole('region', { name: 'Telegram' });
      const review = await within(telegram).findByRole('alert');
      await user.click(within(review).getByRole('button', { name: 'Clear the bot' }));
      await waitFor(() =>
        expect(fetch.calls).toContainEqual({
          method: 'DELETE',
          path: '/api/channel-links/telegram/bot',
          body: undefined,
        }),
      );
      await waitFor(() => expect(within(telegram).queryByRole('link')).toBeNull());
    });

    it('is explained to an admin in Ukrainian', async () => {
      renderAccount(serve({ bot: 'cat_bot', pendingBot, admin: true, language: 'uk' }));
      const telegram = await screen.findByRole('region', { name: 'Telegram' });
      const review = await within(telegram).findByRole('alert');
      expect(review).toHaveTextContent(
        'Бот повідомив нове ім’я. Посилання ведуть до @cat_bot. Ім’я @mittens_bot надійшло від ' +
          'laser-mouse 26 жовт. о 23:40 і не використовується, доки ви його не приймете.',
      );
      expect(
        within(review).getByRole('button', { name: 'Використати @mittens_bot' }),
      ).toBeVisible();
      expect(within(review).getByRole('button', { name: 'Залишити @cat_bot' })).toBeVisible();
      expect(within(review).getByRole('button', { name: 'Забути бота' })).toBeVisible();
    });

    it('is neither asked for nor shown without settings.manage', async () => {
      const fetch = serve({ bot: 'cat_bot', pendingBot });
      renderAccount(fetch);
      const telegram = await screen.findByRole('region', { name: 'Telegram' });
      expect(await within(telegram).findByRole('link', { name: '@cat_bot' })).toBeInTheDocument();
      expect(within(telegram).queryByRole('alert')).toBeNull();
      expect(fetch.calls.map((call) => call.path)).not.toContain(
        '/api/channel-links/telegram/bot/pending',
      );
    });
  });
});
