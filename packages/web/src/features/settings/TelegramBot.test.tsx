import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { activateLocale } from '../../i18n/i18n.ts';
import { fakeFetch, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { TelegramBot } from './TelegramBot.tsx';

const PENDING = {
  username: 'mittens_bot',
  reportedBy: 'laser-mouse',
  reportedAt: '2026-10-26T23:40:00.000Z',
};

function open(start: { bot: string | null; pending: typeof PENDING | null }) {
  let { bot, pending } = start;
  const fetch = fakeFetch((method, path) => {
    if (path === '/api/channel-links/telegram/bot' && method === 'GET') {
      return bot === null
        ? { status: 404, body: { code: 'not_found', message: 'No bot' } }
        : { status: 200, body: { username: bot, reportedAt: '2026-10-26T20:00:00.000Z' } };
    }
    if (path === '/api/channel-links/telegram/bot/pending' && method === 'GET') {
      return { status: 200, body: pending };
    }
    if (path === '/api/channel-links/telegram/bot/accept' && method === 'POST') {
      bot = pending?.username ?? bot;
      pending = null;
      return { status: 204 };
    }
    if (path === '/api/channel-links/telegram/bot/pending' && method === 'DELETE') {
      pending = null;
      return { status: 204 };
    }
    if (path === '/api/channel-links/telegram/bot' && method === 'DELETE') {
      bot = null;
      pending = null;
      return { status: 204 };
    }
    return { status: 404 };
  });
  renderInApp(<TelegramBot />, { fetch, clock: new FakeClock(TEST_NOW) });
  return { fetch };
}

describe('the farm’s Telegram bot', () => {
  afterEach(async () => {
    await activateLocale('en');
  });

  it('names the bot in use', async () => {
    open({ bot: 'cat_bot', pending: null });
    expect(await screen.findByRole('link', { name: '@cat_bot' })).toHaveAttribute(
      'href',
      'https://t.me/cat_bot',
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says when no bot has connected', async () => {
    open({ bot: null, pending: null });
    expect(await screen.findByText(/No bot has connected to the server/)).toBeVisible();
  });

  it('shows a different username, which an admin accepts', async () => {
    const user = userEvent.setup();
    const { fetch } = open({ bot: 'cat_bot', pending: PENDING });
    const review = await screen.findByRole('alert');
    expect(review).toHaveTextContent(
      'The bot reported a new username. Links point to @cat_bot. @mittens_bot was reported ' +
        'by laser-mouse on Oct 26 at 23:40 and is not used until you accept it.',
    );
    expect(await screen.findByRole('link', { name: '@cat_bot' })).toBeInTheDocument();
    await user.click(within(review).getByRole('button', { name: 'Use @mittens_bot' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: '/api/channel-links/telegram/bot/accept',
        body: { username: 'mittens_bot' },
      }),
    );
    expect(await screen.findByRole('link', { name: '@mittens_bot' })).toHaveAttribute(
      'href',
      'https://t.me/mittens_bot',
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('can be dismissed, keeping the bot in use', async () => {
    const user = userEvent.setup();
    const { fetch } = open({ bot: 'cat_bot', pending: PENDING });
    const review = await screen.findByRole('alert');
    await user.click(within(review).getByRole('button', { name: 'Keep @cat_bot' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(fetch.calls).toContainEqual({
      method: 'DELETE',
      path: '/api/channel-links/telegram/bot/pending',
      body: undefined,
    });
  });

  it('lets an admin clear the bot', async () => {
    const user = userEvent.setup();
    const { fetch } = open({ bot: 'cat_bot', pending: PENDING });
    const review = await screen.findByRole('alert');
    await user.click(within(review).getByRole('button', { name: 'Clear the bot' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'DELETE',
        path: '/api/channel-links/telegram/bot',
        body: undefined,
      }),
    );
    await waitFor(() => expect(screen.queryByRole('link')).toBeNull());
  });

  it('is explained in Ukrainian', async () => {
    await activateLocale('uk');
    open({ bot: 'cat_bot', pending: PENDING });
    const review = await screen.findByRole('alert');
    expect(review).toHaveTextContent(
      'Бот повідомив нове ім’я. Посилання ведуть до @cat_bot. Ім’я @mittens_bot надійшло від ' +
        'laser-mouse 26 жовт. о 23:40 і не використовується, доки ви його не приймете.',
    );
    expect(within(review).getByRole('button', { name: 'Забути бота' })).toBeVisible();
  });
});
