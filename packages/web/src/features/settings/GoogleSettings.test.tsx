import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import { fakeFetch, me, TEST_NOW } from '../../test/fixtures.ts';

const clock = new FakeClock(TEST_NOW);

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const admin = me({ permissions: ['settings.manage'] });
const FARM_URL = 'https://farm.catfarm.example';

interface Options {
  publicUrl?: string;
  clientId?: string;
  secret?: boolean;
  /** Whether the Chat app's service account key is saved. */
  key?: boolean;
  /** When Google last called the bot, as the bot reported. */
  lastEventAt?: string | null;
  /** The linked spaces, as the link list carries them. */
  spaces?: Array<Record<string, unknown>>;
  /** The farm's locations by name. */
  locations?: string[];
}

const BOT_EMAIL = 'farm-bot@catfarm-123.iam.gserviceaccount.com';

function serve({
  publicUrl = FARM_URL,
  clientId = '',
  secret = false,
  key = false,
  lastEventAt = null,
  spaces = [],
  locations = ['Cat tower'],
}: Options = {}) {
  let serviceAccountKey = key
    ? { configured: true, clientEmail: BOT_EMAIL, updatedAt: '2026-10-20T10:00:00.000Z' }
    : { configured: false, clientEmail: null, updatedAt: null };
  let farm: Record<string, unknown> = {
    language: 'en',
    timeZone: 'UTC',
    publicUrl,
    googleClientId: clientId,
    googleNewUsers: 'off',
    googleDomains: '',
  };
  let clientSecret = secret
    ? { configured: true, updatedAt: '2026-10-20T10:00:00.000Z' }
    : { configured: false, updatedAt: null };
  return fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') return { status: 200, body: admin };
    if (path === '/api/settings') return { status: 200, body: { farm, mine: {}, effective: farm } };
    if (path === '/api/settings/farm' && method === 'PUT') {
      farm = { ...farm, ...(body as object) };
      return { status: 200, body: { farm, mine: {}, effective: farm } };
    }
    if (path === '/api/settings/google') {
      const url = farm.publicUrl as string;
      return {
        status: 200,
        body: {
          clientId: farm.googleClientId,
          clientSecret,
          serviceAccountKey,
          newUsers: farm.googleNewUsers,
          domains: farm.googleDomains,
          redirectUrl: url === '' ? null : `${url}/api/auth/google/callback`,
          eventUrl: url === '' ? null : `${url}/ext/google-chat/events`,
        },
      };
    }
    if (path === '/api/settings/google/client-secret' && method === 'PUT') {
      clientSecret = { configured: true, updatedAt: TEST_NOW.toISOString() };
      return { status: 200, body: clientSecret };
    }
    if (path === '/api/settings/google/client-secret' && method === 'DELETE') {
      clientSecret = { configured: false, updatedAt: null };
      return { status: 200, body: clientSecret };
    }
    if (path === '/api/settings/google/service-account-key' && method === 'PUT') {
      const value = JSON.parse((body as { value: string }).value) as { client_email?: string };
      if (value.client_email === undefined) {
        return {
          status: 400,
          body: { error: 'invalid_request', message: 'This is not a service account key.' },
        };
      }
      serviceAccountKey = {
        configured: true,
        clientEmail: value.client_email,
        updatedAt: TEST_NOW.toISOString(),
      };
      return { status: 200, body: serviceAccountKey };
    }
    if (path === '/api/settings/google/service-account-key' && method === 'DELETE') {
      serviceAccountKey = { configured: false, clientEmail: null, updatedAt: null };
      return { status: 200, body: serviceAccountKey };
    }
    if (path === '/api/channel-links/google-chat/bot') {
      return {
        status: 200,
        body: {
          username: lastEventAt === null ? null : 'google-chat-app',
          reportedAt: lastEventAt,
          lastEventAt,
        },
      };
    }
    if (path === '/api/channel-links') return { status: 200, body: spaces };
    if (path === '/api/locations') {
      return {
        status: 200,
        body: locations.map((name, index) => ({ id: `loc-${index}`, name, timeZone: null })),
      };
    }
    const settings = /^\/api\/channel-links\/google-chat\/(.+)\/settings$/.exec(path);
    if (settings !== null && method === 'PUT') {
      const address = decodeURIComponent(settings[1] ?? '');
      spaces = spaces.map((space) =>
        space.address === address ? { ...space, settings: body } : space,
      );
      return { status: 200, body };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

function renderAt(path: string, fetch: typeof globalThis.fetch) {
  render(
    <App fetch={fetch} clock={clock} history={createMemoryHistory({ initialEntries: [path] })} />,
  );
}

const GOOGLE = '/settings?tab=external-services&section=google';

describe('the farm’s public address', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is set on the General tab and says what needs it', async () => {
    const fetch = serve({ publicUrl: '' });
    renderAt('/settings', fetch);
    const user = userEvent.setup();

    const form = await screen.findByRole('form', { name: 'Farm settings' });
    const field = within(form).getByLabelText('Public address');
    expect(field).toHaveAccessibleDescription(
      'The address people open the farm at, such as https://farm.catfarm.example. Sign in with Google, Google Chat, AI clients and links in bot messages need it.',
    );
    await user.type(field, FARM_URL);
    await user.click(within(form).getByRole('button', { name: 'Save farm settings' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { publicUrl: FARM_URL },
      }),
    );
  });
});

describe('the Google section of External services', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('opens on Google when the address names it and lists the addresses to copy', async () => {
    renderAt(GOOGLE, serve());

    expect(await screen.findByRole('button', { name: 'Google' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    // The section shows what it loads in its own place first.
    await screen.findByText(`${FARM_URL}/api/auth/google/callback`);
    const addresses = screen.getByRole('region', { name: 'Addresses for Google Cloud' });
    expect(within(addresses).getByText(`${FARM_URL}/api/auth/google/callback`)).toBeInTheDocument();
    expect(within(addresses).getByText(`${FARM_URL}/ext/google-chat/events`)).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(within(addresses).getByRole('button', { name: 'Copy the redirect address' }));
    expect(await navigator.clipboard.readText()).toBe(`${FARM_URL}/api/auth/google/callback`);
  });

  it('asks for the public address first while it is empty', async () => {
    renderAt(GOOGLE, serve({ publicUrl: '' }));

    await screen.findByText(/Set the farm’s public address first/);
    const addresses = screen.getByRole('region', { name: 'Addresses for Google Cloud' });
    expect(within(addresses).getByRole('link', { name: /Public address/ })).toHaveAttribute(
      'href',
      '/settings',
    );
    expect(within(addresses).queryByRole('button', { name: /Copy/ })).not.toBeInTheDocument();
    const signIn = screen.getByRole('region', { name: 'Sign in with Google' });
    expect(
      await within(signIn).findByText(
        /Not set: the farm’s public address, the client ID, the client secret/,
      ),
    ).toBeInTheDocument();
  });

  it('saves the client ID, the secret and new users in one go, never showing the secret back', async () => {
    const fetch = serve();
    renderAt(GOOGLE, fetch);
    const user = userEvent.setup();

    const signIn = await screen.findByRole('region', { name: 'Sign in with Google' });
    expect(await within(signIn).findByText(/Off/)).toBeInTheDocument();
    await user.type(
      within(signIn).getByLabelText('Client ID'),
      '1234-abc.apps.googleusercontent.com',
    );
    await user.type(within(signIn).getByLabelText(/^Client secret/), 'GOCSPX-catnip');
    const domains = within(signIn).getByLabelText('Workspace domains');
    expect(domains).toBeDisabled();
    await user.click(within(signIn).getByRole('checkbox', { name: 'Allow new users to sign in' }));
    expect(
      within(signIn).getByText(
        'Someone from a listed Google Workspace domain who signs in for the first time gets an account without roles. An admin gives roles on the Access tab.',
      ),
    ).toBeInTheDocument();
    await user.type(domains, 'CatFarm.example, kittens.example');
    await user.click(within(signIn).getByRole('button', { name: 'Save Google settings' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: {
          googleClientId: '1234-abc.apps.googleusercontent.com',
          googleNewUsers: 'on',
          googleDomains: 'catfarm.example,kittens.example',
        },
      }),
    );
    expect(fetch.calls).toContainEqual({
      method: 'PUT',
      path: '/api/settings/google/client-secret',
      body: { value: 'GOCSPX-catnip' },
    });
    expect(await within(signIn).findByText('Saved.')).toBeInTheDocument();
    expect(await within(signIn).findByText(/^On/)).toBeInTheDocument();
    expect(within(signIn).queryByLabelText(/^Client secret/)).not.toBeInTheDocument();
    expect(within(signIn).getByText(/Saved on/)).toBeInTheDocument();
  });

  it('replaces and removes a saved secret', async () => {
    const fetch = serve({ clientId: '1234-abc.apps.googleusercontent.com', secret: true });
    renderAt(GOOGLE, fetch);
    const user = userEvent.setup();

    const signIn = await screen.findByRole('region', { name: 'Sign in with Google' });
    await user.click(await within(signIn).findByRole('button', { name: 'Replace' }));
    await user.type(within(signIn).getByLabelText(/^New client secret/), 'GOCSPX-tuna');
    await user.click(within(signIn).getByRole('button', { name: 'Save Google settings' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/google/client-secret',
        body: { value: 'GOCSPX-tuna' },
      }),
    );

    await user.click(await within(signIn).findByRole('button', { name: 'Remove' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Remove the secret' }));
    await waitFor(() => expect(fetch.calls.some((call) => call.method === 'DELETE')).toBe(true));
    expect(await within(signIn).findByLabelText(/^Client secret/)).toBeInTheDocument();
  });

  it('takes the service account key as a file and shows only its email', async () => {
    const fetch = serve();
    renderAt(GOOGLE, fetch);
    const user = userEvent.setup();

    const chat = await screen.findByRole('region', { name: 'Google Chat' });
    expect(within(chat).getByText(/Not set: the service account key/)).toBeInTheDocument();
    const fake = JSON.stringify({
      type: 'service_account',
      client_email: BOT_EMAIL,
      private_key: 'not-a-real-key',
    });
    const input = chat.querySelector('input[type="file"]');
    if (!(input instanceof HTMLInputElement)) throw new Error('no file input');
    await user.upload(input, new File([fake], 'catfarm-key.json', { type: 'application/json' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/google/service-account-key',
        body: { value: fake },
      }),
    );
    expect(await within(chat).findByText(BOT_EMAIL)).toBeInTheDocument();
    expect(within(chat).getByText(/Saved on/)).toBeInTheDocument();
    expect(within(chat).queryByText(/not-a-real-key/)).not.toBeInTheDocument();
    expect(within(chat).getByRole('button', { name: 'Replace file' })).toBeInTheDocument();
  });

  it('shows why a file was refused', async () => {
    renderAt(GOOGLE, serve());
    const user = userEvent.setup();
    const chat = await screen.findByRole('region', { name: 'Google Chat' });
    const input = chat.querySelector('input[type="file"]');
    if (!(input instanceof HTMLInputElement)) throw new Error('no file input');
    await user.upload(
      input,
      new File(['{"type":"other"}'], 'cat.json', { type: 'application/json' }),
    );
    expect(await within(chat).findByText('This is not a service account key.')).toBeInTheDocument();
  });

  it('says when Google last reached the bot, lists no spaces yet and removes the key', async () => {
    const fetch = serve({ key: true, lastEventAt: '2026-10-26T13:18:00.000Z' });
    renderAt(GOOGLE, fetch);
    const user = userEvent.setup();

    const chat = await screen.findByRole('region', { name: 'Google Chat' });
    expect(await within(chat).findByText('The bot is reachable')).toBeInTheDocument();
    expect(within(chat).getByText(/Last request from Google at 13:18/)).toBeInTheDocument();
    expect(within(chat).getByText('No space is linked yet.')).toBeInTheDocument();

    await user.click(within(chat).getByRole('button', { name: 'Remove' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Remove the key' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'DELETE',
        path: '/api/settings/google/service-account-key',
      }),
    );
    expect(
      await within(chat).findByRole('button', { name: 'Choose the key file' }),
    ).toBeInTheDocument();
  });

  it('lists the linked spaces with their day thread and saves a space’s settings', async () => {
    const fetch = serve({ key: true, spaces: [catFarm()] });
    renderAt(GOOGLE, fetch);
    const user = userEvent.setup();

    const chat = await screen.findByRole('region', { name: 'Google Chat' });
    expect(await within(chat).findByText('Cat farm')).toBeInTheDocument();
    expect(within(chat).getByText(/Linked by tabby · day thread at 07:00/)).toBeInTheDocument();
    await user.click(within(chat).getByRole('button', { name: 'Configure Cat farm' }));
    const dialog = await screen.findByRole('dialog', { name: 'Settings of Cat farm' });
    expect(within(dialog).queryByRole('button', { name: /Location/ })).toBeNull();
    await user.click(within(dialog).getByRole('radio', { name: 'With the first person on shift' }));
    await user.click(
      within(dialog).getByRole('checkbox', { name: 'Printer notifications with their buttons' }),
    );
    await user.click(within(dialog).getByRole('checkbox', { name: 'The farm now' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/channel-links/google-chat/spaces%2FAAAAcatfarm/settings',
        body: {
          dayThread: 'on',
          openAt: 'first_on_shift',
          replies: ['time_to_go', 'danger', 'presence_trace', 'printer_notifications'],
          mentionOnDanger: 'on_shift',
          headParts: ['when_to_go', 'visits_today', 'who_will_be_there'],
          locationId: null,
        },
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(
      await within(chat).findByText(/day thread with the first person on shift/),
    ).toBeInTheDocument();
  });

  it('asks which location a space follows only on a farm of several', async () => {
    renderAt(GOOGLE, serve({ key: true, spaces: [catFarm()], locations: ['Cat tower', 'Attic'] }));
    const user = userEvent.setup();
    const chat = await screen.findByRole('region', { name: 'Google Chat' });
    await user.click(await within(chat).findByRole('button', { name: 'Configure Cat farm' }));
    const dialog = await screen.findByRole('dialog', { name: 'Settings of Cat farm' });
    expect(await within(dialog).findByRole('button', { name: /Location/ })).toBeInTheDocument();
  });
});

/** The space "Cat farm", linked by Tabby, with the settings of spec 8.7. */
function catFarm(): Record<string, unknown> {
  return {
    channel: 'google-chat',
    address: 'spaces/AAAAcatfarm',
    userId: 'u-tabby',
    username: 'tabby',
    locale: null,
    chatKind: 'group',
    createdAt: '2026-10-20T10:00:00.000Z',
    notify: true,
    title: 'Cat farm',
    actor: null,
    permissions: [],
    language: 'en',
    timeZone: 'UTC',
    groupS: 30,
    closedMessages: 'leave',
    quiet: { stretches: [], dangerRings: true },
    settings: {
      dayThread: 'on',
      openAt: '07:00',
      replies: ['time_to_go', 'danger', 'presence_trace'],
      mentionOnDanger: 'on_shift',
      headParts: ['when_to_go', 'visits_today', 'who_will_be_there', 'farm_now'],
      locationId: null,
    },
  };
}
