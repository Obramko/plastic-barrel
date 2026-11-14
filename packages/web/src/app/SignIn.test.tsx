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

function renderApp(fetch: typeof globalThis.fetch) {
  return render(<App fetch={fetch} history={createMemoryHistory({ initialEntries: ['/'] })} />);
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
});
