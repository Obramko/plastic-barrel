import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import { fakeFetch, me } from '../../test/fixtures.ts';

const leave = vi.hoisted(() => vi.fn());
vi.mock('./leave.ts', () => ({ leaveFor: leave }));

const clock = new FakeClock(new Date('2026-12-23T18:00:00Z'));

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const PARTS = ['printers', 'production', 'orders', 'customers', 'people', 'stock'];
const CLAUDE = { name: 'Claude', host: 'claude.ai', returnHost: 'claude.ai', local: false };
const PARAMS = {
  response_type: 'code',
  client_id: 'https://claude.ai/oauth/mcp-oauth-client-metadata',
  redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
  code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
  code_challenge_method: 'S256',
  // A client may send any text here and compares it to the letter; this one is no safe number.
  state: '12345678901234567890',
  resource: 'https://farm.example/mcp',
};
const QUERY = `?${new URLSearchParams(PARAMS)}`;
const BACK = 'https://claude.ai/api/mcp/auth_callback?code=purr';

interface Options {
  feature?: 'on' | 'off';
  permissions?: string[];
  signedIn?: boolean;
  parts?: string[];
  /** What the farm says about the request, one answer per asking; the last one stays. */
  checks?: object[];
  answer?: { status: number; body: object };
  query?: string;
}

const ask = (client: object = CLAUDE, parts = PARTS) => ({
  outcome: 'ask',
  client,
  parts,
  redirectTo: null,
});
const page = (outcome: string, redirectTo: string | null = null) => ({
  outcome,
  client: null,
  parts: PARTS,
  redirectTo,
});

function open(options: Options = {}) {
  const {
    feature = 'on',
    permissions = ['printers.view', 'ai.connect'],
    answer = { status: 200, body: { redirectTo: BACK } },
    query = QUERY,
  } = options;
  const checks = [...(options.checks ?? [ask(CLAUDE, options.parts)])];
  let session = options.signedIn ?? true;
  const settings = { language: 'en', timeZone: 'UTC', aiClientsFeature: feature };
  const asked: Record<string, string>[] = [];
  const fetch = fakeFetch((method, path, _body, search) => {
    if (path === '/api/auth/me') {
      return session
        ? { status: 200, body: me({ permissions }) }
        : { status: 401, body: { error: 'Sign in' } };
    }
    if (path === '/api/auth/providers') return { status: 200, body: { google: true } };
    if (path === '/api/auth/login') {
      session = true;
      return { status: 200, body: me({ permissions }) };
    }
    if (path === '/api/settings') {
      return { status: 200, body: { farm: settings, mine: {}, effective: settings } };
    }
    if (path === '/api/ai-clients/request' && method === 'GET') {
      asked.push(Object.fromEntries(search));
      return { status: 200, body: checks.length > 1 ? checks.shift() : checks[0] };
    }
    if (path === '/api/ai-clients/request') return answer;
    return { status: 404, body: { error: 'Not found' } };
  });
  render(
    <App
      fetch={fetch}
      clock={clock}
      history={createMemoryHistory({ initialEntries: [`/authorize${query}`] })}
    />,
  );
  return { fetch, asked };
}

const title = 'Connect Claude to the farm?';
const posts = (fetch: ReturnType<typeof open>['fetch']) =>
  fetch.calls.filter((call) => call.method === 'POST' && call.path === '/api/ai-clients/request');

beforeEach(() => {
  vi.stubGlobal('WebSocket', SilentSocket);
  leave.mockReset();
});
afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe('the page that asks whether an AI client may read the farm', () => {
  it('says who asks, for whom, what it will see and what it will not', async () => {
    const { asked } = open();
    expect(await screen.findByRole('heading', { level: 1, name: title })).toBeVisible();
    const main = screen.getByRole('main');
    expect(main).toHaveTextContent('Request from claude.ai');
    expect(main).toHaveTextContent('You are signed in as whiskers');
    expect(main).toHaveTextContent('Allow only if you have just started connecting it yourself.');
    expect(main).toHaveTextContent('Passwords, keys, printer addresses and camera pictures.');
    const ticks = screen.getAllByRole('checkbox');
    expect(ticks).toHaveLength(6);
    for (const tick of ticks) expect(tick).toBeChecked();
    expect(asked).toEqual([PARAMS]);
  });

  it('names the other host when the answer goes elsewhere', async () => {
    open({ checks: [ask({ ...CLAUDE, returnHost: 'claude.com' })] });
    await screen.findByRole('heading', { name: title });
    expect(screen.getByRole('main')).toHaveTextContent(
      'Request from claude.ai, the answer goes to claude.com',
    );
  });

  it('does not vouch for the name of a program on this computer', async () => {
    open({
      checks: [ask({ ...CLAUDE, name: 'Claude Code', returnHost: 'localhost', local: true })],
    });
    await screen.findByRole('heading', { name: 'Connect Claude Code to the farm?' });
    expect(screen.getByRole('main')).toHaveTextContent(
      'Request from a program on this computer that calls itself Claude Code',
    );
  });

  it('lets it see the ticked parts and goes back to it on Allow', async () => {
    const user = userEvent.setup();
    const { fetch } = open();
    await user.click(await screen.findByRole('checkbox', { name: /^Orders/ }));
    await user.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(leave).toHaveBeenCalledWith(BACK));
    expect(posts(fetch).map((call) => call.body)).toEqual([
      { request: PARAMS, parts: ['printers', 'production', 'people', 'stock'] },
    ]);
    // The answer works once, so the page takes no second one while the browser leaves.
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  });

  it('goes back with a refusal on Cancel', async () => {
    const user = userEvent.setup();
    const { fetch } = open();
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(leave).toHaveBeenCalledWith(BACK));
    expect(posts(fetch).map((call) => call.body)).toEqual([{ request: PARAMS, parts: null }]);
  });

  it('allows nothing with every tick off', async () => {
    const user = userEvent.setup();
    open({ parts: ['printers', 'stock'] });
    await screen.findByRole('heading', { name: title });
    const ticks = screen.getAllByRole('checkbox');
    expect(ticks).toHaveLength(2);
    for (const tick of ticks) await user.click(tick);
    expect(screen.getByRole('button', { name: 'Allow' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
  });

  it('stays and says why when the farm refuses the answer', async () => {
    const user = userEvent.setup();
    open({ answer: { status: 400, body: { code: 'permissions_not_held', error: 'Nothing' } } });
    await user.click(await screen.findByRole('button', { name: 'Allow' }));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(leave).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled();
  });

  it('says that the client could not be checked again, not that something is not allowed', async () => {
    const user = userEvent.setup();
    open({ answer: { status: 400, body: { code: 'client_unchecked', error: 'Gone' } } });
    await user.click(await screen.findByRole('button', { name: 'Allow' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The farm could not check who asks. Start again in the AI client.',
    );
  });

  it('is not there while the farm has AI clients off', async () => {
    const { asked } = open({ feature: 'off' });
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeVisible();
    expect(asked).toEqual([]);
  });

  it('says whom to ask without the permission', async () => {
    const { asked } = open({ permissions: ['printers.view'] });
    expect(
      await screen.findByRole('heading', { name: 'Your account cannot connect AI clients' }),
    ).toBeVisible();
    expect(screen.getByRole('main')).toHaveTextContent(/Ask an administrator/);
    expect(asked).toEqual([]);
  });

  it('offers another try when the client could not be checked', async () => {
    const user = userEvent.setup();
    open({ checks: [page('client_unreadable'), ask()] });
    expect(
      await screen.findByRole('heading', { name: 'claude.ai could not be checked' }),
    ).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: title })).toBeVisible();
  });

  it('gives no way on when the request does not come from the client it names', async () => {
    open({ checks: [page('return_mismatch')] });
    expect(await screen.findByRole('heading', { name: 'This request is not valid' })).toBeVisible();
    const main = screen.getByRole('main');
    expect(main.querySelectorAll('button')).toHaveLength(0);
    expect(leave).not.toHaveBeenCalled();
  });

  it('sends nobody on for a client that asked wrongly until they press', async () => {
    const user = userEvent.setup();
    const back = 'https://claude.ai/api/mcp/auth_callback?error=invalid_request';
    open({ checks: [page('refused', back)] });
    expect(await screen.findByRole('heading', { name: 'This request is not valid' })).toBeVisible();
    expect(screen.getByRole('main')).toHaveTextContent(/claude\.ai .*nothing was connected/);
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(leave).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Go to claude.ai' }));
    expect(leave).toHaveBeenCalledExactlyOnceWith(back);
  });

  it('asks to sign in first and keeps the whole request', async () => {
    const user = userEvent.setup();
    const { asked } = open({ signedIn: false });
    const google = await screen.findByRole('link', { name: 'Sign in with Google' });
    google.addEventListener('click', (event) => event.preventDefault());
    await user.click(google);
    const kept = new URL(sessionStorage.getItem('pb-return-path') ?? '', 'https://farm.example');
    expect(kept.pathname).toBe('/authorize');
    expect(Object.fromEntries(kept.searchParams)).toEqual(PARAMS);

    await user.type(screen.getByLabelText('Username'), 'whiskers');
    await user.type(screen.getByLabelText('Password'), 'meow-meow');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('heading', { name: title })).toBeVisible();
    expect(asked).toEqual([PARAMS]);
  });

  it.each(['1.0', '"purr"', '{"a": 1}', 'true', '007', 'a+b c'])(
    'passes on the state %s to the letter',
    async (state) => {
      const { asked } = open({ query: `?${new URLSearchParams({ ...PARAMS, state })}` });
      await screen.findByRole('heading', { name: title });
      expect(asked).toEqual([{ ...PARAMS, state }]);
    },
  );
});
