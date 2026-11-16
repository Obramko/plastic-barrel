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

/** Luna, whom signing in with Google created; she has no role yet unless `awaiting` is null. */
function serve(awaiting: string | null) {
  let signedIn = true;
  return fakeFetch((method, path) => {
    if (path === '/api/auth/me') {
      return signedIn
        ? {
            status: 200,
            body: me({
              username: 'luna.cat',
              roles: [],
              permissions: [],
              awaitingRoleSince: awaiting,
            }),
          }
        : { status: 401, body: { error: 'Authentication required' } };
    }
    if (method === 'POST' && path === '/api/auth/logout') {
      signedIn = false;
      return { status: 204 };
    }
    if (path === '/api/auth/providers') return { status: 200, body: { google: true } };
    return { status: 404, body: { error: 'Not found' } };
  });
}

describe('a person waiting for a role', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is welcomed, told the admins know, and can sign out', async () => {
    render(<App fetch={serve('2026-11-16T09:00:00.000Z')} history={createMemoryHistory()} />);
    const user = userEvent.setup();

    expect(await screen.findByRole('heading', { name: 'Welcome, luna.cat' })).toBeInTheDocument();
    expect(
      screen.getByText(
        'Your account is created. The farm’s admin has not given you a role yet, so there is nothing to see here. The admins have been told.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Sign in' })).toBeInTheDocument(),
    );
  });

  it('is not shown to someone whose roles an admin took away', async () => {
    render(<App fetch={serve(null)} history={createMemoryHistory()} />);

    expect(await screen.findByRole('heading', { level: 1, name: 'Farm' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /Welcome/ })).not.toBeInTheDocument();
  });
});
