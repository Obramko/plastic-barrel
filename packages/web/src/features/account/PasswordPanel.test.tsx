import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import { fakeFetch, me } from '../../test/fixtures.ts';

const clock = new FakeClock(new Date('2026-11-09T10:00:00Z'));

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const whiskers = me({ permissions: ['printers.view'] });
const FARM_SETTINGS = { language: 'en', timeZone: 'UTC' } as const;

/** A server whose current password for the signed-in person is `purr-purr`. */
function serve({ language }: { language?: 'en' | 'uk' } = {}) {
  const mine = language === undefined ? {} : { language };
  return fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') return { status: 200, body: whiskers };
    if (path === '/api/settings') {
      return {
        status: 200,
        body: { farm: FARM_SETTINGS, mine, effective: { ...FARM_SETTINGS, ...mine } },
      };
    }
    if (path === '/api/auth/password' && method === 'POST') {
      const { currentPassword } = body as { currentPassword: string };
      return currentPassword === 'purr-purr'
        ? { status: 204 }
        : {
            status: 400,
            body: { code: 'wrong_current_password', error: 'The current password is wrong' },
          };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

function renderPassword(fetch: typeof globalThis.fetch) {
  const history = createMemoryHistory({ initialEntries: ['/account?tab=password'] });
  render(<App fetch={fetch} clock={clock} history={history} />);
}

describe('changing my password', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function fill(current: string, next: string, repeat = next) {
    const user = userEvent.setup();
    const form = await screen.findByRole('form', { name: 'Change password' });
    await user.type(within(form).getByLabelText(/^Current password/), current);
    await user.type(within(form).getByLabelText(/^New password/), next);
    await user.type(within(form).getByLabelText(/^Repeat the new password/), repeat);
    return { user, form };
  }

  it('has its own tab, with signing out elsewhere ticked', async () => {
    renderPassword(serve());

    const tabs = await screen.findByRole('tablist', { name: 'Account' });
    expect(within(tabs).getByRole('tab', { name: 'Password' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    const form = await screen.findByRole('form', { name: 'Change password' });
    expect(within(form).getByRole('checkbox', { name: /Sign out everywhere else/ })).toBeChecked();
  });

  it('changes the password and signs out everywhere else by default', async () => {
    const fetch = serve();
    renderPassword(fetch);
    const { user, form } = await fill('purr-purr', 'meow-meow-meow');

    await user.click(within(form).getByRole('button', { name: 'Change password' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: '/api/auth/password',
        body: {
          currentPassword: 'purr-purr',
          newPassword: 'meow-meow-meow',
          endOtherSessions: true,
        },
      }),
    );
    expect(
      await within(form).findByText('Password changed. Other browsers and devices are signed out.'),
    ).toBeInTheDocument();
    expect(within(form).getByLabelText(/^Current password/)).toHaveValue('');
    expect(within(form).getByLabelText(/^New password/)).toHaveValue('');
  });

  it('keeps the other sessions when the box is unticked', async () => {
    const fetch = serve();
    renderPassword(fetch);
    const { user, form } = await fill('purr-purr', 'meow-meow-meow');

    await user.click(within(form).getByRole('checkbox', { name: /Sign out everywhere else/ }));
    await user.click(within(form).getByRole('button', { name: 'Change password' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: '/api/auth/password',
        body: {
          currentPassword: 'purr-purr',
          newPassword: 'meow-meow-meow',
          endOtherSessions: false,
        },
      }),
    );
    expect(await within(form).findByText('Password changed.')).toBeInTheDocument();
  });

  it('shows a wrong current password under its field and keeps what was typed', async () => {
    renderPassword(serve());
    const { user, form } = await fill('hiss-hiss', 'meow-meow-meow');

    await user.click(within(form).getByRole('button', { name: 'Change password' }));

    const current = within(form).getByLabelText(/^Current password/);
    await waitFor(() =>
      expect(current).toHaveAccessibleDescription('The current password is wrong.'),
    );
    expect(current).toHaveAttribute('aria-invalid', 'true');
    expect(within(form).getByLabelText(/^New password/)).toHaveValue('meow-meow-meow');
  });

  it('does not send a new password that the repeat does not match', async () => {
    const fetch = serve();
    renderPassword(fetch);
    const { user, form } = await fill('purr-purr', 'meow-meow-meow', 'meow-meow-mew');

    await user.click(within(form).getByRole('button', { name: 'Change password' }));

    expect(await within(form).findByText('The new passwords do not match.')).toBeInTheDocument();
    expect(fetch.calls.some((call) => call.path === '/api/auth/password')).toBe(false);
  });

  it('does not send a new password shorter than 8 characters', async () => {
    const fetch = serve();
    renderPassword(fetch);
    const { user, form } = await fill('purr-purr', 'mew');

    await user.click(within(form).getByRole('button', { name: 'Change password' }));

    expect((await within(form).findAllByText('Use at least 8 characters.')).length).toBeGreaterThan(
      0,
    );
    expect(fetch.calls.some((call) => call.path === '/api/auth/password')).toBe(false);
  });

  it('speaks Ukrainian', async () => {
    renderPassword(serve({ language: 'uk' }));

    const tabs = await screen.findByRole('tablist', { name: 'Акаунт' });
    expect(within(tabs).getByRole('tab', { name: 'Пароль' })).toBeInTheDocument();
    const form = await screen.findByRole('form', { name: 'Зміна пароля' });
    expect(within(form).getByLabelText(/^Поточний пароль/)).toBeInTheDocument();
    expect(within(form).getByLabelText(/^Повторіть новий пароль/)).toBeInTheDocument();
    expect(
      within(form).getByRole('checkbox', { name: /Вийти скрізь, крім цього браузера/ }),
    ).toBeChecked();
    expect(within(form).getByRole('button', { name: 'Змінити пароль' })).toBeInTheDocument();
  });
});
