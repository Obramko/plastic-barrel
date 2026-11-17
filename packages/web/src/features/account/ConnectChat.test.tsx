import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import { fakeFetch, me } from '../../test/fixtures.ts';

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const TOKEN = 'purr-purr-offer-token';
const OFFER = `/api/channel-links/offers/${TOKEN}`;

interface Offer {
  chatKind: 'private' | 'group';
  title: string | null;
}

/** A server that offers one chat; `signedIn` false answers 401 until someone signs in. */
function serve(offer: Offer | null, signedIn = true) {
  let session = signedIn;
  let used = false;
  return fakeFetch((method, path) => {
    if (path === '/api/auth/me') {
      return session ? { status: 200, body: me() } : { status: 401, body: { error: 'Sign in' } };
    }
    if (path === '/api/auth/providers') return { status: 200, body: { google: true } };
    if (method === 'POST' && path === '/api/auth/login') {
      session = true;
      return { status: 200, body: me() };
    }
    const gone = {
      status: 400,
      body: { code: 'invalid_link_offer', error: 'Unknown, used or expired link offer' },
    };
    if (method === 'GET' && path === OFFER) {
      if (offer === null || used) return gone;
      return {
        status: 200,
        body: { channel: 'google-chat', ...offer, expiresAt: '2026-11-16T10:15:00.000Z' },
      };
    }
    if (method === 'POST' && path === `${OFFER}/accept`) {
      if (offer === null || used) return gone;
      used = true;
      return {
        status: 200,
        body: {
          channel: 'google-chat',
          address: 'spaces/cat-farm',
          userId: me().id,
          username: 'whiskers',
          locale: null,
          chatKind: offer.chatKind,
          title: offer.title,
          notify: true,
          createdAt: '2026-11-16T10:00:00.000Z',
        },
      };
    }
    return { status: 404 };
  });
}

function open(fetch: typeof globalThis.fetch, at = `/connect/${TOKEN}`) {
  render(<App fetch={fetch} history={createMemoryHistory({ initialEntries: [at] })} />);
}

describe('connecting a chat from a button the bot sent', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    sessionStorage.clear();
  });

  it('names a space and connects it on Connect', async () => {
    const fetch = serve({ chatKind: 'group', title: 'Cat farm' });
    open(fetch);
    const user = userEvent.setup();
    expect(await screen.findByText('Google Chat space “Cat farm”')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    expect(await screen.findByRole('heading', { name: 'Chat connected' })).toBeVisible();
    expect(fetch.calls).toContainEqual({
      method: 'POST',
      path: `${OFFER}/accept`,
      body: undefined,
    });
    expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull();
  });

  it('names a direct message', async () => {
    open(serve({ chatKind: 'private', title: null }));
    expect(await screen.findByText('Google Chat: direct message')).toBeVisible();
  });

  it('connects nothing on Cancel', async () => {
    const fetch = serve({ chatKind: 'private', title: null });
    open(fetch);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(
      await screen.findByText('Nothing was connected. You can close this page.'),
    ).toBeVisible();
    expect(fetch.calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('says when the offer is used or expired', async () => {
    open(serve(null));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This link is unknown, used or expired. Ask the bot for a new one.',
    );
    expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull();
  });

  it('asks to sign in first, then comes back to the chat', async () => {
    open(serve({ chatKind: 'group', title: 'Cat farm' }, false));
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Username'), 'whiskers');
    await user.type(screen.getByLabelText('Password'), 'meow-meow');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Google Chat space “Cat farm”')).toBeVisible();
  });

  it('remembers the page across sign-in with Google and returns to it', async () => {
    const fetch = serve({ chatKind: 'group', title: 'Cat farm' }, false);
    open(fetch);
    const google = await screen.findByRole('link', { name: 'Sign in with Google' });
    google.addEventListener('click', (event) => event.preventDefault());
    await userEvent.setup().click(google);
    expect(sessionStorage.getItem('pb-return-path')).toBe(`/connect/${TOKEN}`);
  });

  it('opens the remembered page once signed in at the start page', async () => {
    sessionStorage.setItem('pb-return-path', `/connect/${TOKEN}`);
    open(serve({ chatKind: 'group', title: 'Cat farm' }), '/');
    await waitFor(() => expect(screen.getByText('Google Chat space “Cat farm”')).toBeVisible());
    expect(sessionStorage.getItem('pb-return-path')).toBeNull();
  });
});
