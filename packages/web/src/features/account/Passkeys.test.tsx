import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import { fakeFetch, me } from '../../test/fixtures.ts';

const device = vi.hoisted(() => ({ startRegistration: vi.fn(), startAuthentication: vi.fn() }));
vi.mock('@simplewebauthn/browser', () => device);

const clock = new FakeClock(new Date('2026-12-22T10:00:00Z'));

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const FARM_SETTINGS = { language: 'en', timeZone: 'UTC' } as const;
const PHONE = {
  id: '7d1f6b7e-3c41-4b0f-9f2a-1a2b3c4d5e6f',
  name: 'Phone',
  works: true,
  host: 'localhost',
  createdAt: '2026-12-20T10:00:00.000Z',
  lastUsedAt: null as string | null,
};
const HERE = window.location.origin;

interface Options {
  unavailable?: string | null;
  origin?: string | null;
  passkeys?: (typeof PHONE)[];
  password?: boolean;
  signedIn?: boolean;
  /** What the server says to the last step of signing in. */
  signIn?: { status: number; body: object };
}

function serve(options: Options = {}) {
  const { unavailable = null, origin = HERE, password = true, signedIn = true } = options;
  let passkeys = options.passkeys ?? [];
  return fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') {
      return signedIn
        ? { status: 200, body: me({ permissions: ['printers.view'] }) }
        : { status: 401, body: { error: 'Authentication required' } };
    }
    if (path === '/api/auth/providers') {
      return { status: 200, body: { google: false, passkeys: origin } };
    }
    if (path === '/api/settings') {
      return { status: 200, body: { farm: FARM_SETTINGS, mine: {}, effective: FARM_SETTINGS } };
    }
    if (path === '/api/me/identities') return { status: 200, body: { password, identities: [] } };
    if (path === '/api/me/passkeys/options') {
      return !password || (body as { currentPassword?: string }).currentPassword === 'purr-purr'
        ? { status: 200, body: { challenge: 'abc' } }
        : { status: 400, body: { code: 'wrong_current_password', error: 'Wrong' } };
    }
    if (path === '/api/me/passkeys' && method === 'POST') {
      passkeys = [...passkeys, { ...PHONE, name: (body as { name: string }).name }];
      return { status: 201, body: passkeys.at(-1) };
    }
    if (path === '/api/me/passkeys') {
      return { status: 200, body: { unavailable, origin, passkeys } };
    }
    if (path === `/api/me/passkeys/${PHONE.id}` && method === 'DELETE') {
      passkeys = [];
      return { status: 204 };
    }
    if (path === '/api/auth/passkey/options') return { status: 200, body: { challenge: 'xyz' } };
    if (path === '/api/auth/passkey') {
      return options.signIn ?? { status: 200, body: me({ permissions: ['printers.view'] }) };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

function renderAt(fetch: typeof globalThis.fetch, at: string) {
  const history = createMemoryHistory({ initialEntries: [at] });
  render(<App fetch={fetch} clock={clock} history={history} />);
}

const dismissed = () => Object.assign(new Error('No'), { name: 'NotAllowedError' });

beforeEach(() => {
  vi.stubGlobal('WebSocket', SilentSocket);
  vi.stubGlobal('PublicKeyCredential', class {});
  device.startRegistration.mockReset().mockResolvedValue({ id: 'made' });
  device.startAuthentication.mockReset().mockResolvedValue({ id: 'signed' });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('passkeys on the account page', () => {
  async function section(options: Options = {}) {
    const fetch = serve(options);
    renderAt(fetch, '/account');
    return { fetch, passkeys: await screen.findByRole('region', { name: 'Passkeys' }) };
  }

  it('adds one after the current password', async () => {
    const { fetch, passkeys } = await section();
    const user = userEvent.setup();
    await user.click(await within(passkeys).findByRole('button', { name: 'Add passkey' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add passkey' });
    await user.type(within(dialog).getByLabelText('Name'), 'Phone');
    await user.type(within(dialog).getByLabelText('Current password'), 'nope-nope');
    await user.click(within(dialog).getByRole('button', { name: 'Add passkey' }));
    expect(await within(dialog).findByText('The current password is wrong.')).toBeInTheDocument();
    expect(device.startRegistration).not.toHaveBeenCalled();

    await user.clear(within(dialog).getByLabelText('Current password'));
    await user.type(within(dialog).getByLabelText('Current password'), 'purr-purr');
    await user.click(within(dialog).getByRole('button', { name: 'Add passkey' }));

    expect(await within(passkeys).findByText('Phone')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(device.startRegistration).toHaveBeenCalledWith({ optionsJSON: { challenge: 'abc' } });
    expect(fetch.calls).toContainEqual({
      method: 'POST',
      path: '/api/me/passkeys',
      body: { name: 'Phone', credential: { id: 'made' } },
    });
  });

  it('asks for no password from someone without one, and says when the device made none', async () => {
    device.startRegistration.mockRejectedValue(dismissed());
    const { passkeys } = await section({ password: false });
    const user = userEvent.setup();
    await user.click(await within(passkeys).findByRole('button', { name: 'Add passkey' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add passkey' });
    await waitFor(() =>
      expect(within(dialog).queryByLabelText('Current password')).not.toBeInTheDocument(),
    );
    await user.type(within(dialog).getByLabelText('Name'), 'Phone');
    await user.click(within(dialog).getByRole('button', { name: 'Add passkey' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Your device did not make a passkey. Try again.',
    );

    device.startRegistration.mockRejectedValue(
      Object.assign(new Error('Known'), { name: 'InvalidStateError' }),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Add passkey' }));
    expect(
      await within(dialog).findByText('This device already has a passkey for your account.'),
    ).toBeInTheDocument();
  });

  it('removes one after a question', async () => {
    const { passkeys } = await section({ passkeys: [PHONE] });
    const user = userEvent.setup();
    expect(
      await within(passkeys).findByText(/Added on Dec 20, 2026 · Never used/),
    ).toBeInTheDocument();
    await user.click(within(passkeys).getByRole('button', { name: 'Remove Phone' }));
    const dialog = await screen.findByRole('dialog', { name: 'Remove Phone?' });
    await user.click(within(dialog).getByRole('button', { name: 'Remove passkey' }));
    await waitFor(() => expect(within(passkeys).queryByText('Phone')).not.toBeInTheDocument());
  });

  it.each([
    ['no_address', null, 'the farm has no public address'],
    ['not_https', null, 'over HTTPS only'],
    ['ip_address', null, 'is an IP address'],
    [null, 'https://farm.catfarm.example', 'Passkeys work only at the farm’s public address'],
  ])('says why none can be added: %s', async (unavailable, origin, text) => {
    const { passkeys } = await section({
      unavailable,
      origin,
      passkeys: [{ ...PHONE, works: false, host: 'old.catfarm.example' }],
    });
    expect(await within(passkeys).findByText(new RegExp(text))).toBeInTheDocument();
    expect(within(passkeys).queryByRole('button', { name: 'Add passkey' })).toBeNull();
    expect(within(passkeys).getByText(/old\.catfarm\.example/)).toBeInTheDocument();
    if (origin !== null) {
      expect(within(passkeys).getByRole('link', { name: origin })).toHaveAttribute(
        'href',
        `${origin}/account`,
      );
    }
  });

  it('says when the browser has no passkeys', async () => {
    vi.unstubAllGlobals();
    vi.stubGlobal('WebSocket', SilentSocket);
    const { passkeys } = await section();
    expect(
      await within(passkeys).findByText('This browser cannot use passkeys.'),
    ).toBeInTheDocument();
  });
});

describe('signing in with a passkey', () => {
  const button = () => screen.findByRole('button', { name: 'Sign in with a passkey' });

  it('opens the farm', async () => {
    const fetch = serve({ signedIn: false });
    renderAt(fetch, '/account');
    await userEvent.setup().click(await button());
    expect(await screen.findByRole('heading', { name: 'Your account' })).toBeInTheDocument();
    expect(device.startAuthentication).toHaveBeenCalledWith({ optionsJSON: { challenge: 'xyz' } });
    expect(fetch.calls).toContainEqual({
      method: 'POST',
      path: '/api/auth/passkey',
      body: { id: 'signed' },
    });
  });

  it('says why it did not work', async () => {
    renderAt(
      serve({
        signedIn: false,
        signIn: { status: 403, body: { code: 'user_blocked', error: '' } },
      }),
      '/',
    );
    const user = userEvent.setup();
    device.startAuthentication.mockRejectedValueOnce(dismissed());
    await user.click(await button());
    expect(await screen.findByText(/No passkey was used/)).toBeInTheDocument();
    await user.click(await button());
    expect(await screen.findByRole('alert')).toHaveTextContent('This account is blocked.');
  });

  it('is not offered at another address or in a browser without passkeys', async () => {
    const elsewhere = serve({ signedIn: false, origin: 'https://farm.catfarm.example' });
    renderAt(elsewhere, '/');
    await screen.findByLabelText('Username');
    await waitFor(() =>
      expect(elsewhere.calls.some((call) => call.path === '/api/auth/providers')).toBe(true),
    );
    expect(screen.queryByRole('button', { name: 'Sign in with a passkey' })).toBeNull();
  });
});
