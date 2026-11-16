import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import { fakeFetch, me } from '../../test/fixtures.ts';

const clock = new FakeClock(new Date('2026-11-16T10:00:00Z'));

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const whiskers = me({ permissions: ['printers.view'] });
const FARM_SETTINGS = { language: 'en', timeZone: 'UTC' } as const;

interface Options {
  /** Whether the farm offers sign-in with Google; yes by default. */
  google?: boolean;
  /** The address of the linked Google account; none by default. */
  linked?: string;
  /** Whether the account has a password; yes by default. */
  password?: boolean;
}

function serve({ google = true, linked, password = true }: Options = {}) {
  let identities =
    linked === undefined
      ? []
      : [{ provider: 'google', email: linked, createdAt: '2026-11-15T10:00:00.000Z' }];
  return fakeFetch((method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: whiskers };
    if (path === '/api/auth/providers') return { status: 200, body: { google } };
    if (path === '/api/settings') {
      return {
        status: 200,
        body: { farm: FARM_SETTINGS, mine: {}, effective: FARM_SETTINGS },
      };
    }
    if (path === '/api/me/identities') return { status: 200, body: { password, identities } };
    if (path === '/api/me/identities/google' && method === 'DELETE') {
      if (!password) {
        return {
          status: 409,
          body: { code: 'password_required', error: 'Set a password before unlinking' },
        };
      }
      identities = [];
      return { status: 204 };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

function renderAccount(fetch: typeof globalThis.fetch, at = '/account') {
  const history = createMemoryHistory({ initialEntries: [at] });
  render(<App fetch={fetch} clock={clock} history={history} />);
  return history;
}

describe('the Google account on the account page', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('offers to link Google when none is linked', async () => {
    renderAccount(serve());

    const google = await screen.findByRole('region', { name: 'Google' });
    expect(await within(google).findByText('Not linked')).toBeInTheDocument();
    expect(within(google).getByRole('link', { name: 'Link Google' })).toHaveAttribute(
      'href',
      '/api/auth/google/start?purpose=link',
    );
  });

  it('shows the linked address and unlinks it', async () => {
    const fetch = serve({ linked: 'whiskers@example.com' });
    renderAccount(fetch);
    const user = userEvent.setup();

    const google = await screen.findByRole('region', { name: 'Google' });
    expect(await within(google).findByText('whiskers@example.com')).toBeInTheDocument();
    await user.click(within(google).getByRole('button', { name: 'Unlink' }));

    expect(await within(google).findByText('Not linked')).toBeInTheDocument();
    expect(fetch.calls).toContainEqual({
      method: 'DELETE',
      path: '/api/me/identities/google',
      body: undefined,
    });
  });

  it('asks for a password before unlinking the only way to sign in', async () => {
    renderAccount(serve({ linked: 'whiskers@example.com', password: false }));
    const user = userEvent.setup();

    const google = await screen.findByRole('region', { name: 'Google' });
    await user.click(await within(google).findByRole('button', { name: 'Unlink' }));

    expect(await within(google).findByRole('alert')).toHaveTextContent(
      'Set a password first, or you will have no way to sign in.',
    );
    await user.click(within(google).getByRole('link', { name: 'Open the Password tab' }));
    expect(await screen.findByRole('tab', { name: 'Password' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('says who holds a Google account that is taken, then clears the address', async () => {
    const history = renderAccount(serve(), '/account?google=taken&user=tiger');

    const google = await screen.findByRole('region', { name: 'Google' });
    expect(await within(google).findByRole('alert')).toHaveTextContent(
      'This Google account is already linked to another farm account (tiger).',
    );
    await waitFor(() => expect(history.location.search).toBe(''));
  });

  it('says a taken account without naming anyone when the server does not', async () => {
    renderAccount(serve(), '/account?google=taken');

    const google = await screen.findByRole('region', { name: 'Google' });
    expect(await within(google).findByRole('alert')).toHaveTextContent(
      'This Google account is already linked to another farm account.',
    );
  });

  it('confirms a link', async () => {
    renderAccount(serve({ linked: 'whiskers@example.com' }), '/account?google=linked');
    const google = await screen.findByRole('region', { name: 'Google' });
    expect(await within(google).findByRole('status')).toHaveTextContent(
      'Your Google account is linked.',
    );
  });

  it('says when linking did not finish', async () => {
    renderAccount(serve(), '/account?google=failed');
    const google = await screen.findByRole('region', { name: 'Google' });
    expect(await within(google).findByRole('alert')).toHaveTextContent(
      'Linking did not finish. Try again.',
    );
  });

  it('has no Google row while the farm does not offer Google and nothing is linked', async () => {
    const fetch = serve({ google: false });
    renderAccount(fetch);

    await screen.findByRole('form', { name: 'General settings' });
    await waitFor(() =>
      expect(fetch.calls.some((call) => call.path === '/api/auth/providers')).toBe(true),
    );
    expect(screen.queryByRole('region', { name: 'Google' })).not.toBeInTheDocument();
  });
});
