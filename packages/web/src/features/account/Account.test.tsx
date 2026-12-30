import { FakeClock } from '@plastic-barrel/core';
import { createBrowserHistory, createMemoryHistory } from '@tanstack/react-router';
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
  chatKind: 'private',
  createdAt: '2026-10-25T09:00:00.000Z',
  notify: true,
  title: null,
};

interface Options {
  codeStatus?: number;
  /** Makes the server refuse a change to the user's own settings with this message. */
  refuseMine?: string;
  /** The signed-in user's language override; none by default. */
  language?: 'en' | 'uk';
  /** The Telegram bot's username, once the bot has reported it; unknown by default. */
  bot?: string;
  /** Signs in as someone who may use the camera light (`lights.use`). */
  lights?: boolean;
  /** Signs in as someone who may change farm settings (`settings.manage`). */
  admin?: boolean;
  /** Whiskers's Google Chat direct message is linked too. */
  googleChat?: boolean;
}

const FARM_SETTINGS = {
  language: 'en',
  timeZone: 'UTC',
  visitToleranceMin: 20,
  visitIntervalMin: 0,
  notificationGroupS: 30,
  closedMessages: 'leave',
  spoolRunoutNotice: 'visit',
  spoolRunoutAway: 'farewell',
  lightAuto: 'off',
  lightIdleMin: 5,
  visitLights: 'on',
} as const;

function serve({
  codeStatus = 201,
  refuseMine,
  language,
  bot: reported,
  lights,
  admin,
  googleChat,
}: Options = {}) {
  const bot = reported;
  const signedIn = {
    ...whiskers,
    permissions: [
      ...whiskers.permissions,
      ...(admin === true ? ['settings.manage'] : []),
      ...(lights === true ? ['lights.use'] : []),
    ],
  };
  let tokens = [shelfDisplay];
  let links = googleChat
    ? [
        chat,
        {
          ...chat,
          channel: 'google-chat',
          address: 'spaces/AAAAwhiskers',
          locale: 'en',
          createdAt: '2026-10-26T09:00:00.000Z',
        },
      ]
    : [chat];
  let mine: Record<string, unknown> = language === undefined ? {} : { language };
  const settings = () => ({
    farm: FARM_SETTINGS,
    mine,
    effective: { ...FARM_SETTINGS, ...mine },
  });
  const fetch = fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') return { status: 200, body: signedIn };
    if (path === '/api/settings') return { status: 200, body: settings() };
    if (path === '/api/settings/mine' && method === 'PUT') {
      if (refuseMine !== undefined) return { status: 400, body: { error: refuseMine } };
      mine = { ...mine, ...(body as object) };
      for (const [key, value] of Object.entries(mine)) if (value === null) delete mine[key];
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
    if (method === 'DELETE' && path === '/api/channel-links/mine/telegram/505') {
      links = [];
      return { status: 204 };
    }
    if (path === '/api/channel-links/google-chat/bot' && method === 'GET') {
      return { status: 200, body: { username: null, reportedAt: null, lastEventAt: null } };
    }
    if (method === 'PATCH' && path === '/api/channel-links/telegram/505') {
      links = links.map((link) => ({ ...link, ...(body as { notify: boolean }) }));
      return { status: 200, body: links[0] };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
  /** The bot redeems a code for the chat, as when someone scans the QR code and presses Start. */
  const scan = (address: string) => {
    links = [...links, { ...chat, address, createdAt: '2026-10-26T23:45:00.000Z' }];
  };
  return Object.assign(fetch, { scan });
}

/**
 * Opens the account page, on one of its tabs when named; `notifications` and `channels` open the
 * sections of the notification settings page that took over the account's Notifications tab.
 */
function renderAccount(fetch: typeof globalThis.fetch, tab?: string) {
  const at =
    tab === undefined
      ? '/account'
      : tab === 'notifications'
        ? '/notification-settings?section=what-and-when'
        : tab === 'channels'
          ? '/notification-settings?section=channels'
          : `/account?tab=${tab}`;
  const history = createMemoryHistory({ initialEntries: [at] });
  render(<App fetch={fetch} clock={clock} history={history} />);
  return history;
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
    const form = await screen.findByRole('form', { name: 'Загальні налаштування' });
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

  it('splits the account into tabs and opens the one its address names', async () => {
    renderAccount(serve(), 'tokens');

    const tabs = await screen.findByRole('tablist', { name: 'Account' });
    expect(
      within(tabs)
        .getAllByRole('tab')
        .map((tab) => tab.textContent),
    ).toEqual(['General', 'Visits', 'Schedule', 'Personalisation', 'Password', 'Tokens']);
    expect(within(tabs).getByRole('tab', { name: 'Tokens' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.queryByRole('form', { name: 'General settings' })).toBeNull();
    // Notifications have a page of their own (release spec 5.1).
    expect(screen.getByRole('link', { name: 'Notification settings' })).toHaveAttribute(
      'href',
      '/notification-settings',
    );
  });

  describe('notification settings', () => {
    it('shows the grouping window and the closed message choice', async () => {
      renderAccount(serve(), 'notifications');

      const form = await screen.findByRole('form', { name: 'Notification settings' });
      const window = within(form).getByRole('textbox', { name: 'Grouping window (seconds)' });
      expect(window).toHaveValue('30');
      expect(form).toHaveTextContent('Follows the farm: 30 seconds');
      const closed = within(form).getByRole('radiogroup', { name: 'Messages already sent' });
      expect(within(closed).getByRole('radio', { name: 'Leave as sent' })).toBeChecked();
      expect(within(closed).getByRole('radio', { name: 'Mark as closed' })).not.toBeChecked();
      expect(closed).toHaveAccessibleDescription(
        /goes a day after it was sent\. Follows the farm: leave as sent/,
      );
      expect(within(form).queryByRole('button', { name: /Use the farm’s/ })).toBeNull();
    });

    it('saves my own grouping window and takes it back on request', async () => {
      const fetch = serve();
      renderAccount(fetch, 'notifications');
      const user = userEvent.setup();

      const form = await screen.findByRole('form', { name: 'Notification settings' });
      const window = within(form).getByRole('textbox', { name: 'Grouping window (seconds)' });
      await user.clear(window);
      await user.type(window, '120');
      await user.click(within(form).getByRole('button', { name: 'Save my settings' }));
      await waitFor(() =>
        expect(fetch.calls).toContainEqual({
          method: 'PUT',
          path: '/api/settings/mine',
          body: { notificationGroupS: 120 },
        }),
      );

      expect(form).toHaveTextContent('The farm’s value: 30 seconds');
      await user.click(
        await within(form).findByRole('button', { name: 'Use the farm’s grouping window' }),
      );
      expect(window).toHaveValue('30');
      await user.click(within(form).getByRole('button', { name: 'Save my settings' }));
      await waitFor(() =>
        expect(fetch.calls).toContainEqual({
          method: 'PUT',
          path: '/api/settings/mine',
          body: { notificationGroupS: null },
        }),
      );
      await waitFor(() =>
        expect(
          within(form).queryByRole('button', { name: 'Use the farm’s grouping window' }),
        ).toBeNull(),
      );
    });

    it('shows the switch to be woken by a failure off, and saves it on for me', async () => {
      const fetch = serve();
      renderAccount(fetch, 'notifications');
      const user = userEvent.setup();

      const form = await screen.findByRole('form', { name: 'Notification settings' });
      const wake = within(form).getByRole('switch', {
        name: 'Wake me when a print stops at night',
      });
      expect(wake).not.toBeChecked();
      await user.click(wake);
      await user.click(within(form).getByRole('button', { name: 'Save my settings' }));
      await waitFor(() =>
        expect(fetch.calls).toContainEqual({
          method: 'PUT',
          path: '/api/settings/mine',
          body: { wakeOnFailure: 'on' },
        }),
      );
    });

    it('saves how I hear of a spool that will run out and goes back to the location', async () => {
      const fetch = serve();
      renderAccount(fetch, 'notifications');
      const user = userEvent.setup();

      const form = await screen.findByRole('form', { name: 'Notification settings' });
      const away = within(form).getByRole('radiogroup', {
        name: 'A spool that will run out when nobody is there',
      });
      const inherit = within(away).getByRole('radio', { name: /^As in the location/ });
      expect(inherit).toBeChecked();
      expect(inherit).toHaveAccessibleName(
        /Farm: quietly, in the farewell\. A location may have its own\.$/,
      );
      const save = async (spoolRunoutAway: string | null) => {
        await user.click(within(form).getByRole('button', { name: 'Save my settings' }));
        await waitFor(() =>
          expect(fetch.calls).toContainEqual({
            method: 'PUT',
            path: '/api/settings/mine',
            body: { spoolRunoutAway },
          }),
        );
      };
      await user.click(within(away).getByRole('radio', { name: /^At once, with a sound/ }));
      await save('at_once');
      await user.click(inherit);
      await save(null);
    });

    it('saves my own choice for messages already sent and takes it back on request', async () => {
      const fetch = serve();
      renderAccount(fetch, 'notifications');
      const user = userEvent.setup();

      const form = await screen.findByRole('form', { name: 'Notification settings' });
      await user.click(within(form).getByRole('radio', { name: 'Mark as closed' }));
      await user.click(within(form).getByRole('button', { name: 'Save my settings' }));
      await waitFor(() =>
        expect(fetch.calls).toContainEqual({
          method: 'PUT',
          path: '/api/settings/mine',
          body: { closedMessages: 'mark' },
        }),
      );

      expect(form).toHaveTextContent('The farm’s value: leave as sent');
      await user.click(
        await within(form).findByRole('button', {
          name: 'Use the farm’s choice for sent messages',
        }),
      );
      expect(within(form).getByRole('radio', { name: 'Leave as sent' })).toBeChecked();
      await user.click(within(form).getByRole('button', { name: 'Save my settings' }));
      await waitFor(() =>
        expect(fetch.calls).toContainEqual({
          method: 'PUT',
          path: '/api/settings/mine',
          body: { closedMessages: null },
        }),
      );
    });

    it('speaks Ukrainian', async () => {
      renderAccount(serve({ language: 'uk' }), 'notifications');

      const form = await screen.findByRole('form', { name: 'Налаштування сповіщень' });
      expect(
        within(form).getByRole('textbox', { name: 'Вікно групування (секунди)' }),
      ).toBeInTheDocument();
      const closed = within(form).getByRole('radiogroup', { name: 'Уже надіслані повідомлення' });
      expect(within(closed).getByRole('radio', { name: 'Залишати як є' })).toBeChecked();
      expect(
        within(closed).getByRole('radio', { name: 'Позначати закритими' }),
      ).toBeInTheDocument();
      expect(closed).toHaveAccessibleDescription(/в якому нема чого закривати\./);
    });
  });

  it('keeps the chosen tab in the address, without a new history entry', async () => {
    const history = renderAccount(serve());
    const user = userEvent.setup();

    expect(await screen.findByRole('form', { name: 'General settings' })).toBeInTheDocument();
    const length = history.length;
    await user.click(screen.getByRole('tab', { name: 'Visits' }));
    expect(await screen.findByRole('form', { name: 'Visit settings' })).toBeInTheDocument();
    expect(history.location.search).toBe('?tab=visits');
    expect(history.length).toBe(length);

    await user.click(screen.getByRole('tab', { name: 'General' }));
    expect(await screen.findByRole('form', { name: 'General settings' })).toBeInTheDocument();
    expect(history.location.search).toBe('');
  });

  it('shows no tokens tab without tokens.own, and opens General for its address', async () => {
    const fetch = fakeFetch((_method, path) =>
      path === '/api/auth/me'
        ? { status: 200, body: { ...whiskers, permissions: ['printers.view'] } }
        : path === '/api/settings'
          ? { status: 200, body: { farm: FARM_SETTINGS, mine: {}, effective: FARM_SETTINGS } }
          : { status: 404, body: { error: 'Not found' } },
    );
    renderAccount(fetch, 'tokens');

    const tabs = await screen.findByRole('tablist', { name: 'Account' });
    expect(within(tabs).queryByRole('tab', { name: 'Tokens' })).toBeNull();
    expect(within(tabs).getByRole('tab', { name: 'General' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('shows a Lights tab after Visits to someone who may use the light', async () => {
    renderAccount(serve({ lights: true }));
    const tabs = await screen.findByRole('tablist', { name: 'Account' });
    expect(
      within(tabs)
        .getAllByRole('tab')
        .map((tab) => tab.textContent),
    ).toEqual(['General', 'Visits', 'Schedule', 'Lights', 'Personalisation', 'Password', 'Tokens']);
  });

  it('the Lights tab of Your account saves Auto light and Idle limit', async () => {
    const fetch = serve({ lights: true });
    renderAccount(fetch, 'lights');
    const user = userEvent.setup();

    const form = await screen.findByRole('form', { name: 'Light settings' });
    const autoLight = within(form).getByRole('radiogroup', { name: 'Auto light' });
    // Both show the farm's value they override.
    expect(within(autoLight).getByRole('radio', { name: 'Off' })).toBeChecked();
    expect(within(form).getByText(/Follows the farm: off/)).toBeInTheDocument();
    expect(within(form).getByText(/Follows the farm: 5 minutes/)).toBeInTheDocument();
    expect(within(form).queryByRole('button', { name: /Use the farm’s/ })).toBeNull();

    await user.click(within(autoLight).getByRole('radio', { name: 'On' }));
    expect(within(form).getByText(/The farm’s value: off/)).toBeInTheDocument();
    await user.click(within(form).getByRole('button', { name: /Idle limit/ }));
    await user.click(await screen.findByRole('option', { name: 'Never' }));
    await user.click(within(form).getByRole('button', { name: 'Save my settings' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/mine',
        body: { lightAuto: 'on', lightIdleMin: 0 },
      }),
    );
    expect(
      await within(form).findByRole('button', { name: 'Use the farm’s idle limit' }),
    ).toBeInTheDocument();
  });

  it('the personal idle limit offers "never"', async () => {
    renderAccount(serve({ lights: true }), 'lights');
    const user = userEvent.setup();
    const form = await screen.findByRole('form', { name: 'Light settings' });
    await user.click(within(form).getByRole('button', { name: /Idle limit/ }));
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual([
      '1 minute',
      '5 minutes',
      '15 minutes',
      '30 minutes',
      '60 minutes',
      'Never',
    ]);
  });

  it('saves each tab’s settings on their own', async () => {
    const fetch = serve();
    renderAccount(fetch, 'visits');
    const user = userEvent.setup();

    const form = await screen.findByRole('form', { name: 'Visit settings' });
    const tolerance = within(form).getByRole('textbox', { name: 'Visit tolerance (minutes)' });
    await user.clear(tolerance);
    await user.type(tolerance, '30');
    await user.click(within(form).getByRole('button', { name: 'Save my settings' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/mine',
        body: { visitToleranceMin: 30 },
      }),
    );
    expect(within(form).queryByRole('radio', { name: 'English' })).toBeNull();
  });

  it('shows a new token once and forgets it after closing', async () => {
    const fetch = serve();
    renderAccount(fetch, 'tokens');
    const user = userEvent.setup();

    const tokens = await screen.findByRole('tabpanel', { name: 'Tokens' });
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
    renderAccount(serve(), 'tokens');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Create token' }));
    const dialog = await screen.findByRole('dialog', { name: 'Create token' });
    expect(within(dialog).getAllByRole('checkbox')).toHaveLength(4);
    expect(within(dialog).queryByRole('checkbox', { name: /users\.manage/ })).toBeNull();
  });

  it('revokes a token after asking', async () => {
    const fetch = serve();
    renderAccount(fetch, 'tokens');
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
    renderAccount(serve(), 'channels');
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
      renderAccount(fetch, 'channels');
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
      renderAccount(fetch, 'channels');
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
    renderAccount(serve({ codeStatus: 403 }), 'channels');
    const user = userEvent.setup();

    const telegram = await screen.findByRole('region', { name: 'Telegram' });
    await user.click(within(telegram).getByRole('button', { name: 'Get a link code' }));
    expect(await within(telegram).findByRole('alert')).toHaveTextContent(
      'Create link codes from a signed-in session',
    );
  });

  it('unlinks a chat', async () => {
    const fetch = serve();
    renderAccount(fetch, 'channels');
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

  it('turns notifications to a linked chat off and on', async () => {
    const fetch = serve();
    renderAccount(fetch, 'channels');
    const user = userEvent.setup();

    const telegram = await screen.findByRole('region', { name: 'Telegram' });
    const toggle = await within(telegram).findByRole('switch', { name: 'Send notifications here' });
    expect(toggle).toBeChecked();
    expect(toggle).toHaveAccessibleDescription('Telegram chat 505');
    await user.click(toggle);
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PATCH',
        path: '/api/channel-links/telegram/505',
        body: { notify: false },
      }),
    );
    await waitFor(() => expect(toggle).not.toBeChecked());
    await user.click(toggle);
    await waitFor(() => expect(toggle).toBeChecked());
  });

  it('lists a Google Chat chat in its own panel, with its switch', async () => {
    const fetch = serve({ googleChat: true });
    renderAccount(fetch, 'channels');

    const google = await screen.findByRole('region', { name: 'Google Chat' });
    const toggle = await within(google).findByRole('switch', { name: 'Send notifications here' });
    expect(toggle).toHaveAccessibleDescription('Google Chat: direct message');
    const telegram = screen.getByRole('region', { name: 'Telegram' });
    expect(within(telegram).queryByText('Google Chat: direct message')).toBeNull();
    expect(within(telegram).getByText('Telegram chat 505')).toBeInTheDocument();
  });

  it('gives a link code for Google Chat', async () => {
    const fetch = serve({ googleChat: true });
    renderAccount(fetch, 'channels');
    const user = userEvent.setup();

    const google = await screen.findByRole('region', { name: 'Google Chat' });
    await user.click(within(google).getByRole('button', { name: 'Get a link code' }));
    expect(await within(google).findByText('K7QM2XPA')).toBeInTheDocument();
    expect(within(google).getByText('/link K7QM2XPA')).toBeInTheDocument();
    expect(fetch.calls).toContainEqual({
      method: 'POST',
      path: '/api/channel-links/codes',
      body: { channel: 'google-chat' },
    });
  });

  it('shows no Google Chat panel to a farm without the bot', async () => {
    renderAccount(serve(), 'channels');
    await screen.findByRole('region', { name: 'Telegram' });
    expect(screen.queryByRole('region', { name: 'Google Chat' })).toBeNull();
  });

  it('links to the bot with a QR code, then to a deep link that carries the code', async () => {
    renderAccount(serve({ bot: 'cat_bot' }), 'channels');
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
    renderAccount(serve(), 'channels');
    const user = userEvent.setup();

    const telegram = await screen.findByRole('region', { name: 'Telegram' });
    await user.click(within(telegram).getByRole('button', { name: 'Get a link code' }));
    expect(await within(telegram).findByText('K7QM2XPA')).toBeInTheDocument();
    expect(within(telegram).queryByRole('link')).toBeNull();
    expect(within(telegram).queryByRole('img')).toBeNull();
    expect(telegram).toHaveTextContent('Send /link K7QM2XPA to the farm’s bot by 23:53.');
  });

  it('says why there is no QR code while the bot has not reported', async () => {
    renderAccount(serve(), 'channels');
    const user = userEvent.setup();

    const telegram = await screen.findByRole('region', { name: 'Telegram' });
    const why =
      'No QR code yet: the farm’s bot has not connected to the server. ' +
      'It is not running or not set up.';
    await waitFor(() => expect(telegram).toHaveTextContent(why));
    await user.click(within(telegram).getByRole('button', { name: 'Get a link code' }));
    expect(await within(telegram).findByText('K7QM2XPA')).toBeInTheDocument();
    expect(telegram).toHaveTextContent(why);
  });

  it('gives no reason for a missing QR code once the bot has reported', async () => {
    renderAccount(serve({ bot: 'cat_bot' }), 'channels');
    const telegram = await screen.findByRole('region', { name: 'Telegram' });
    expect(await within(telegram).findByRole('img', { name: /QR code/ })).toBeInTheDocument();
    expect(telegram).not.toHaveTextContent('No QR code yet');
  });

  it('says why there is no QR code in Ukrainian', async () => {
    renderAccount(serve({ language: 'uk' }), 'channels');
    const telegram = await screen.findByRole('region', { name: 'Telegram' });
    await waitFor(() =>
      expect(telegram).toHaveTextContent(
        'QR-коду поки немає: бот ферми ще не підключився до сервера. ' +
          'Він не запущений або не налаштований.',
      ),
    );
  });

  it('explains the deep link in Ukrainian', async () => {
    renderAccount(serve({ bot: 'cat_bot', language: 'uk' }), 'channels');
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

  it('leaves a bot waiting for a decision to Farm settings', async () => {
    const fetch = serve({ bot: 'cat_bot', admin: true });
    renderAccount(fetch, 'channels');
    const telegram = await screen.findByRole('region', { name: 'Telegram' });
    expect(await within(telegram).findByRole('link', { name: '@cat_bot' })).toBeInTheDocument();
    expect(fetch.calls.map((call) => call.path)).not.toContain(
      '/api/channel-links/telegram/bot/pending',
    );
  });

  describe('unsaved changes', () => {
    /** Changes the visit tolerance on the Visits tab without saving it. */
    async function changeTolerance(user: ReturnType<typeof userEvent.setup>) {
      const form = await screen.findByRole('form', { name: 'Visit settings' });
      const tolerance = within(form).getByRole('textbox', { name: 'Visit tolerance (minutes)' });
      await waitFor(() => expect(tolerance).toHaveValue('20'));
      await user.clear(tolerance);
      await user.type(tolerance, '35');
      return tolerance;
    }

    async function leaveForTheFarm(user: ReturnType<typeof userEvent.setup>) {
      await user.click(screen.getAllByRole('link', { name: 'Farm' })[0] as HTMLElement);
      return screen.findByRole('dialog', { name: 'You have unsaved changes' });
    }

    it('lets the person stay with their changes', async () => {
      const fetch = serve();
      const history = renderAccount(fetch, 'visits');
      const user = userEvent.setup();
      const tolerance = await changeTolerance(user);

      const dialog = await leaveForTheFarm(user);
      await user.click(within(dialog).getByRole('button', { name: 'Stay' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(history.location.pathname).toBe('/account');
      expect(tolerance).toHaveValue('35');
      expect(fetch.calls.some((call) => call.method === 'PUT')).toBe(false);
    });

    it('leaves without saving on Discard', async () => {
      const fetch = serve();
      const history = renderAccount(fetch, 'visits');
      const user = userEvent.setup();
      await changeTolerance(user);

      const dialog = await leaveForTheFarm(user);
      await user.click(within(dialog).getByRole('button', { name: 'Discard' }));
      await waitFor(() => expect(history.location.pathname).toBe('/'));
      expect(fetch.calls.some((call) => call.method === 'PUT')).toBe(false);
    });

    it('saves and then leaves on Save', async () => {
      const fetch = serve();
      const history = renderAccount(fetch, 'visits');
      const user = userEvent.setup();
      await changeTolerance(user);

      const dialog = await leaveForTheFarm(user);
      await user.click(within(dialog).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(history.location.pathname).toBe('/'));
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/mine',
        body: { visitToleranceMin: 35 },
      });
    });

    it('stays on the form with the server’s reason when the save fails', async () => {
      const fetch = serve({ refuseMine: 'visitToleranceMin is too big' });
      const history = renderAccount(fetch, 'visits');
      const user = userEvent.setup();
      const tolerance = await changeTolerance(user);

      const dialog = await leaveForTheFarm(user);
      await user.click(within(dialog).getByRole('button', { name: 'Save' }));
      const form = screen.getByRole('form', { name: 'Visit settings' });
      expect(await within(form).findByRole('alert')).toHaveTextContent(
        'visitToleranceMin is too big',
      );
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(history.location.pathname).toBe('/account');
      expect(tolerance).toHaveValue('35');
    });

    it('asks before switching to another tab', async () => {
      const history = renderAccount(serve(), 'visits');
      const user = userEvent.setup();
      await changeTolerance(user);

      await user.click(screen.getByRole('tab', { name: 'General' }));
      const dialog = await screen.findByRole('dialog', { name: 'You have unsaved changes' });
      expect(history.location.search).toBe('?tab=visits');
      await user.click(within(dialog).getByRole('button', { name: 'Discard' }));
      expect(await screen.findByRole('form', { name: 'General settings' })).toBeInTheDocument();
      expect(history.location.search).toBe('');
    });

    it('does not ask once the changes are saved', async () => {
      const history = renderAccount(serve(), 'visits');
      const user = userEvent.setup();
      await changeTolerance(user);
      const form = screen.getByRole('form', { name: 'Visit settings' });
      await user.click(within(form).getByRole('button', { name: 'Save my settings' }));
      expect(await within(form).findByRole('status')).toHaveTextContent('Saved');

      await user.click(screen.getAllByRole('link', { name: 'Farm' })[0] as HTMLElement);
      await waitFor(() => expect(history.location.pathname).toBe('/'));
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('asks the browser to confirm closing the tab with changes', async () => {
      window.history.replaceState(null, '', '/account?tab=visits');
      try {
        render(<App fetch={serve()} clock={clock} history={createBrowserHistory()} />);
        const user = userEvent.setup();
        const unload = () => {
          const event = new Event('beforeunload', { cancelable: true });
          window.dispatchEvent(event);
          return event.defaultPrevented;
        };
        await screen.findByRole('form', { name: 'Visit settings' });
        expect(unload()).toBe(false);
        await changeTolerance(user);
        expect(unload()).toBe(true);
      } finally {
        window.history.replaceState(null, '', '/');
      }
    });

    it('asks in Ukrainian', async () => {
      renderAccount(serve({ language: 'uk' }), 'visits');
      const user = userEvent.setup();
      const form = await screen.findByRole('form', { name: 'Налаштування обходів' });
      const tolerance = within(form).getByRole('textbox', { name: 'Допуск обходу (хвилини)' });
      await waitFor(() => expect(tolerance).toHaveValue('20'));
      await user.clear(tolerance);
      await user.type(tolerance, '35');
      await user.click(screen.getAllByRole('link', { name: 'Ферма' })[0] as HTMLElement);

      const dialog = await screen.findByRole('dialog', { name: 'Є незбережені зміни' });
      expect(
        within(dialog)
          .getAllByRole('button')
          .map((button) => button.textContent),
      ).toEqual(expect.arrayContaining(['Зберегти', 'Відкинути', 'Залишитися']));
    });
  });
});
