import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeFetch, me } from '../test/fixtures.ts';
import { App } from './App.tsx';

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

function renderApp(fetch: typeof globalThis.fetch, at = '/') {
  const history = createMemoryHistory({ initialEntries: [at] });
  render(<App fetch={fetch} history={history} />);
  return history;
}

/** Nobody is signed in; the server offers Google when `google` is true. */
function signedOutServer(google: boolean) {
  return fakeFetch((_method, path) => {
    if (path === '/api/auth/me') return { status: 401, body: { error: 'Authentication required' } };
    if (path === '/api/auth/providers') return { status: 200, body: { google } };
    return { status: 404 };
  });
}

describe('sign-in', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows an error for a wrong password and lets the user try again', async () => {
    const fetch = fakeFetch((method, path) => {
      if (path === '/api/auth/me')
        return { status: 401, body: { error: 'Authentication required' } };
      if (method === 'POST' && path === '/api/auth/login') {
        return { status: 401, body: { error: 'Invalid username or password' } };
      }
      return { status: 404 };
    });
    renderApp(fetch);
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText('Username'), 'whiskers');
    await user.type(screen.getByLabelText('Password'), 'not-the-treats');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Wrong username or password.');
    expect(fetch.calls).toContainEqual({
      method: 'POST',
      path: '/api/auth/login',
      body: { username: 'whiskers', password: 'not-the-treats' },
    });
    expect(screen.getByLabelText('Password')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled();
  });

  it('says how long to wait after too many failed attempts', async () => {
    const fetch = fakeFetch((method, path) => {
      if (path === '/api/auth/me')
        return { status: 401, body: { error: 'Authentication required' } };
      if (method === 'POST' && path === '/api/auth/login') {
        return {
          status: 429,
          body: {
            code: 'too_many_attempts',
            error: 'Too many failed sign-in attempts; try again later',
            retryAfterSec: 30,
          },
        };
      }
      return { status: 404 };
    });
    renderApp(fetch);
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText('Username'), 'whiskers');
    await user.type(screen.getByLabelText('Password'), 'not-the-treats');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many failed attempts. Try again in 1 minute.',
    );
  });

  it('keeps the field labels at the small size they had before settings got bigger labels', async () => {
    const fetch = fakeFetch((_method, path) =>
      path === '/api/auth/me'
        ? { status: 401, body: { error: 'Authentication required' } }
        : { status: 404 },
    );
    renderApp(fetch);

    await screen.findByLabelText('Username');
    for (const label of ['Username', 'Password']) {
      const element = screen.getByText(label);
      expect(element, label).toHaveClass('text-meta', 'font-medium', 'text-muted');
      expect(element, label).not.toHaveClass('text-heading');
      expect(element.nextElementSibling, `${label} asterisk`).toHaveClass('text-meta');
    }
  });

  it('asks for both fields before it calls the server', async () => {
    const fetch = fakeFetch((_method, path) =>
      path === '/api/auth/me'
        ? { status: 401, body: { error: 'Authentication required' } }
        : { status: 404 },
    );
    renderApp(fetch);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Sign in' }));

    expect(await screen.findByText('Enter your username.')).toBeInTheDocument();
    expect(fetch.calls.some((call) => call.path === '/api/auth/login')).toBe(false);
  });

  it('opens the app after signing in and returns to sign-in after signing out', async () => {
    let signedIn = false;
    const fetch = fakeFetch((method, path) => {
      if (path === '/api/auth/me') {
        return signedIn
          ? { status: 200, body: me() }
          : { status: 401, body: { error: 'Authentication required' } };
      }
      if (method === 'POST' && path === '/api/auth/login') {
        signedIn = true;
        return { status: 200, body: me() };
      }
      if (method === 'POST' && path === '/api/auth/logout') {
        signedIn = false;
        return { status: 204 };
      }
      if (path === '/api/printers') return { status: 200, body: [] };
      return { status: 404 };
    });
    renderApp(fetch);
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText('Username'), 'whiskers');
    await user.type(screen.getByLabelText('Password'), 'tuna-tuna');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'Farm' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Access' })).not.toBeInTheDocument();

    await user.click(screen.getAllByRole('button', { name: 'Sign out' })[0] as HTMLElement);
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Sign in' })).toBeInTheDocument(),
    );
  });

  it('goes back to sign-in when the server answers 401 to a signed-in request', async () => {
    const fetch = fakeFetch((_method, path) => {
      if (path === '/api/auth/me') return { status: 200, body: me() };
      if (path === '/api/printers')
        return { status: 401, body: { error: 'Authentication required' } };
      return { status: 404 };
    });
    renderApp(fetch);

    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('offers Google under the password form and above the kiosk mode once the farm set it up', async () => {
    renderApp(signedOutServer(true));

    const google = await screen.findByRole('link', { name: 'Sign in with Google' });
    expect(google).toHaveAttribute('href', '/api/auth/google/start?purpose=sign-in');
    const signIn = screen.getByRole('button', { name: 'Sign in' });
    const kiosk = screen.getByRole('button', { name: /Kiosk mode/ });
    // Password first, then Google, then the kiosk (Google spec 5.1).
    expect(signIn.compareDocumentPosition(google) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(google.compareDocumentPosition(kiosk) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows no Google button while the farm has not set it up', async () => {
    const fetch = signedOutServer(false);
    renderApp(fetch);

    await screen.findByRole('button', { name: /Kiosk mode/ });
    await waitFor(() =>
      expect(fetch.calls.some((call) => call.path === '/api/auth/providers')).toBe(true),
    );
    expect(screen.queryByRole('link', { name: 'Sign in with Google' })).not.toBeInTheDocument();
  });

  it('names the Google account that is linked to nobody, then clears the address', async () => {
    const history = renderApp(
      signedOutServer(true),
      '/?signIn=not_linked&email=stray%40example.com',
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The Google account stray@example.com is not linked to any farm account. Sign in with your password and link Google on your account page.',
    );
    await waitFor(() => expect(history.location.search).toBe(''));
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('says when sign-in with Google did not finish', async () => {
    renderApp(signedOutServer(true), '/?signIn=failed');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Sign in with Google did not finish. Try again.',
    );
  });

  it('says when the person Google vouched for is blocked', async () => {
    renderApp(signedOutServer(true), '/?signIn=blocked');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This account is blocked. Ask whoever looks after the farm to unblock it.',
    );
  });

  it('says to wait after too many attempts through Google', async () => {
    renderApp(signedOutServer(true), '/?signIn=throttled');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many failed attempts. Wait a few minutes and try again.',
    );
  });

  it('explains a forgotten password without asking for a name', async () => {
    renderApp(signedOutServer(false));
    const user = userEvent.setup();
    const more = await screen.findByRole('button', { name: 'Forgot your password?' });
    expect(screen.queryByText('/password')).not.toBeVisible();
    await user.click(more);
    expect(more).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('/password')).toBeVisible();
  });
});
