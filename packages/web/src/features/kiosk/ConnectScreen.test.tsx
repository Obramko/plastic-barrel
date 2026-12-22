import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import { ME_KEY } from '../../app/session.ts';
import { fakeFetch, me, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { ConnectScreen } from './ConnectScreen.tsx';
import { isKioskDevice, markKioskDevice } from './kioskDevice.ts';

const clock = new FakeClock(TEST_NOW);
const CODE = 'K7M2QXB9RT';
const KIOSK_ME = me({
  id: '00000000-0000-4000-8000-0000000000b1',
  username: 'kiosk-0a1b2c3d',
  roles: ['kiosk'],
  permissions: ['notifications.view', 'printers.operate', 'printers.view'],
  kiosk: {
    id: '00000000-0000-4000-8000-0000000000b1',
    name: 'Farm screen',
    kind: 'touch',
    screenName: 'By the rack',
  },
});

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

beforeEach(() => {
  vi.stubGlobal('WebSocket', SilentSocket);
  localStorage.clear();
  document.documentElement.style.fontSize = '';
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

/** A server with nobody signed in that hands out pairings; `claims` answers the screen's claims. */
function server(
  options: {
    claims?: () => { status: number; body?: unknown };
    redeem?: (code: string) => { status: number; body?: unknown };
    expiresInMs?: number;
  } = {},
) {
  let pairings = 0;
  const fetch = fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') return { status: 401, body: { error: 'Authentication required' } };
    if (method === 'POST' && path === '/api/kiosk/pairings') {
      pairings += 1;
      return {
        status: 201,
        body: {
          code: pairings === 1 ? CODE : 'ABCDEFGH23',
          secret: `secret-${pairings}`,
          expiresAt: new Date(
            clock.now().getTime() + (options.expiresInMs ?? 600_000),
          ).toISOString(),
        },
      };
    }
    if (method === 'POST' && path === '/api/kiosk/pairings/claim') {
      return options.claims?.() ?? { status: 202, body: { status: 'waiting' } };
    }
    if (method === 'POST' && path === '/api/kiosk/redeem') {
      return (
        options.redeem?.((body as { code: string }).code) ?? {
          status: 400,
          body: { error: 'Wrong code', code: 'wrong_code' },
        }
      );
    }
    return { status: 404 };
  });
  return Object.assign(fetch, { pairings: () => pairings });
}

describe('kiosk mode on the sign-in page', () => {
  it('offers kiosk mode, which shows the connect screen and is remembered', async () => {
    const fetch = server();
    render(<App fetch={fetch} history={createMemoryHistory({ initialEntries: ['/'] })} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Kiosk mode/ }));
    expect(await screen.findByRole('heading', { name: 'Connect this screen' })).toBeVisible();
    expect(isKioskDevice()).toBe(true);
    expect(document.documentElement.style.fontSize).toBe('150%');

    await user.click(screen.getByRole('button', { name: 'Sign in with a password' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeVisible();
    expect(isKioskDevice()).toBe(false);
    expect(document.documentElement).not.toHaveAttribute('data-kiosk');
  });

  it('a signed-out kiosk screen shows the connect screen, never the password sign-in', async () => {
    markKioskDevice();
    render(<App fetch={server()} history={createMemoryHistory({ initialEntries: ['/'] })} />);
    expect(await screen.findByRole('heading', { name: 'Connect this screen' })).toBeVisible();
    expect(screen.queryByLabelText('Password')).toBeNull();
  });

  it('a signed-in kiosk gets its own frame, not the app', async () => {
    const fetch = fakeFetch((_, path) =>
      path === '/api/auth/me' ? { status: 200, body: KIOSK_ME } : { status: 404 },
    );
    render(<App fetch={fetch} history={createMemoryHistory({ initialEntries: ['/'] })} />);
    expect(await screen.findByRole('navigation', { name: 'Kiosk' })).toBeVisible();
    expect(isKioskDevice()).toBe(true);
    expect(screen.queryByRole('navigation', { name: 'Main menu' })).toBeNull();
  });
});

describe('the connect screen', () => {
  const show = (fetch: typeof globalThis.fetch, pollMs = 20) =>
    renderInApp(<ConnectScreen onPassword={() => {}} pollMs={pollMs} />, { fetch, clock });

  it('shows a QR code that holds the pair address', async () => {
    show(server());
    const qr = await screen.findByRole('img', { name: 'QR code to connect this screen' });
    expect(qr.parentElement?.dataset.value).toBe(`${window.location.origin}/pair?code=${CODE}`);
    expect(screen.getByRole('img', { name: 'The code changes in 10 minutes' })).toBeVisible();
  });

  it('signs in once the phone approved the code', async () => {
    let asks = 0;
    const fetch = server({
      claims: () => {
        asks += 1;
        return asks < 3
          ? { status: 202, body: { status: 'waiting' } }
          : { status: 200, body: KIOSK_ME };
      },
    });
    const { queryClient } = show(fetch);
    await waitFor(() => expect(queryClient.getQueryData(ME_KEY)).toEqual(KIOSK_ME));
    expect(fetch.calls).toContainEqual({
      method: 'POST',
      path: '/api/kiosk/pairings/claim',
      body: { secret: 'secret-1' },
    });
  });

  it('sends the code once eight digits are typed', async () => {
    const fetch = server({
      redeem: (code) => (code === '48312706' ? { status: 200, body: KIOSK_ME } : { status: 400 }),
    });
    const { queryClient } = show(fetch, 60_000);
    const user = userEvent.setup();
    for (const digit of '48312706') {
      await user.click(await screen.findByRole('button', { name: digit }));
    }
    await waitFor(() => expect(queryClient.getQueryData(ME_KEY)).toEqual(KIOSK_ME));
  });

  it('a wrong code clears the boxes and says where to get a new one', async () => {
    show(server(), 60_000);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '1' }));
    await user.keyboard('2345678');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Wrong code. Ask for a new one in Settings → Kiosks.',
    );
    const boxes = screen.getByRole('status', { name: 'Code typed so far' });
    expect(boxes).toHaveAttribute('data-invalid', 'true');
    expect(within(boxes).queryByText('1')).toBeNull();
  });

  it('keeps every digit typed fast on a keyboard', async () => {
    const codes: string[] = [];
    show(
      server({
        redeem: (code) => {
          codes.push(code);
          return { status: 400 };
        },
      }),
      60_000,
    );
    await screen.findByRole('button', { name: '1' });
    for (const key of '48312706') window.dispatchEvent(new KeyboardEvent('keydown', { key }));
    await waitFor(() => expect(codes).toEqual(['48312706']));
  });

  it('fetches a new code when the old one runs out', async () => {
    const fetch = server({ expiresInMs: 0 });
    show(fetch, 60_000);
    await waitFor(() => expect(fetch.pairings()).toBeGreaterThanOrEqual(2), { timeout: 3_000 });
  });
});
