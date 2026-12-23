import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import { fakeFetch, me } from '../../test/fixtures.ts';

const clock = new FakeClock(new Date('2026-12-23T18:00:00Z'));

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const PARTS = ['printers', 'production', 'orders', 'customers', 'people', 'stock'];
const CLAUDE = {
  id: '00000000-0000-4000-8000-00000000ca01',
  kind: 'oauth',
  name: 'Claude',
  returnHost: 'claude.ai',
  parts: PARTS,
  createdAt: '2026-12-23T10:00:00.000Z',
  lastUsedAt: '2026-12-23T17:55:00.000Z' as string | null,
};
const CODE = {
  ...CLAUDE,
  id: '00000000-0000-4000-8000-00000000ca02',
  name: 'Claude Code',
  returnHost: 'localhost',
  parts: ['printers', 'production'],
};
const LAPTOP = {
  ...CLAUDE,
  id: '00000000-0000-4000-8000-00000000ca03',
  kind: 'token',
  name: 'Workshop laptop',
  returnHost: null,
  parts: ['printers'],
  createdAt: '2026-12-20T10:00:00.000Z',
  lastUsedAt: null,
};

interface Options {
  feature?: 'on' | 'off';
  permissions?: string[];
  address?: string | null;
  reachable?: boolean;
  parts?: string[];
  connections?: object[];
  language?: 'en' | 'uk';
}

function open(options: Options = {}) {
  const {
    feature = 'on',
    permissions = ['printers.view', 'ai.connect'],
    address = 'https://farm.example/mcp',
    reachable = address !== null,
    parts = PARTS,
    language = 'en',
  } = options;
  let connections = options.connections ?? [CLAUDE, CODE, LAPTOP];
  const settings = { language, timeZone: 'UTC', aiClientsFeature: feature };
  const fetch = fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') return { status: 200, body: me({ permissions }) };
    if (path === '/api/settings') {
      return { status: 200, body: { farm: settings, mine: {}, effective: settings } };
    }
    if (path === '/api/ai-clients') {
      return { status: 200, body: { address, reachable, parts, connections } };
    }
    if (path === '/api/ai-clients/tokens' && method === 'POST') {
      const made = { ...LAPTOP, ...(body as object) };
      connections = [...connections, made];
      return { status: 201, body: { ...made, token: 'pbt_cat-wand-secret' } };
    }
    if (path === `/api/ai-clients/${CLAUDE.id}` && method === 'DELETE') {
      connections = connections.filter((one) => one !== CLAUDE);
      return { status: 204 };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
  const history = createMemoryHistory({ initialEntries: ['/account?tab=ai-clients'] });
  render(<App fetch={fetch} clock={clock} history={history} />);
  return fetch;
}

const panel = () => screen.findByRole('tabpanel', { name: 'AI clients' });

beforeEach(() => vi.stubGlobal('WebSocket', SilentSocket));
afterEach(() => vi.unstubAllGlobals());

describe('the AI clients of an account', () => {
  it.each([
    ['the farm has them off', { feature: 'off' as const }],
    ['the person may not connect one', { permissions: ['printers.view'] }],
  ])('has no tab while %s', async (_when, options) => {
    const fetch = open(options);
    expect(await screen.findByRole('tab', { name: 'General' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await waitFor(() => expect(fetch.calls.some((c) => c.path === '/api/settings')).toBe(true));
    expect(screen.queryByRole('tab', { name: 'AI clients' })).toBeNull();
    expect(fetch.calls.some((call) => call.path === '/api/ai-clients')).toBe(false);
  });

  it('gives the address to add in Claude', async () => {
    const user = userEvent.setup();
    open();
    const tab = within(await panel());
    expect(await tab.findByText('https://farm.example/mcp')).toBeInTheDocument();
    expect(tab.queryByText(/cannot reach/)).toBeNull();
    await user.click(tab.getByRole('button', { name: 'Copy the address' }));
    expect(await navigator.clipboard.readText()).toBe('https://farm.example/mcp');
    expect(tab.getByRole('link', { name: /step by step/i })).toHaveAttribute(
      'href',
      '/docs/getting-started/ai-clients',
    );
  });

  it.each([
    ['no public address', null, `${window.location.origin}/mcp`],
    [
      'an address of this computer only',
      'http://localhost:18080/mcp',
      'http://localhost:18080/mcp',
    ],
  ])('says what cannot reach a farm with %s', async (_when, address, shown) => {
    open({ address, reachable: false });
    const tab = within(await panel());
    expect(
      await tab.findByText(/Claude on the web and on a phone cannot reach this farm/),
    ).toBeInTheDocument();
    expect(tab.getByText(shown)).toBeInTheDocument();
  });

  it('lists each client with what it sees and when it last asked', async () => {
    open();
    const tab = within(await panel());
    await tab.findByText('Workshop laptop');
    const [claude, code, laptop] = tab.getAllByRole('listitem');
    expect(claude).toHaveTextContent('Claude · claude.ai');
    expect(claude).toHaveTextContent(
      'Sees printers, queues and prints, orders, customers, people, spools and catalog',
    );
    expect(claude).toHaveTextContent('Connected on Dec 23, 2026 · Used 5 min ago');
    expect(code).toHaveTextContent('Claude Code · a program on a computer');
    expect(code).toHaveTextContent('Sees printers, queues and prints');
    expect(laptop).toHaveTextContent('Workshop laptop · token');
    expect(laptop).toHaveTextContent('Never used');
  });

  it('says when a client sees nothing any more, and when there is none', async () => {
    open({ connections: [{ ...CLAUDE, parts: [] }] });
    expect(await screen.findByText(/Sees nothing now/)).toBeInTheDocument();
  });

  it('says that nothing is connected yet', async () => {
    open({ connections: [] });
    expect(await screen.findByText('No AI client is connected.')).toBeInTheDocument();
  });

  it('asks before it disconnects one', async () => {
    const user = userEvent.setup();
    const fetch = open();
    await user.click(await screen.findByRole('button', { name: 'Disconnect Claude' }));
    const dialog = await screen.findByRole('dialog', { name: 'Disconnect Claude?' });
    expect(fetch.calls.some((call) => call.method === 'DELETE')).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: 'Disconnect' }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Disconnect Claude' })).toBeNull(),
    );
    expect(screen.getByRole('button', { name: 'Disconnect Claude Code' })).toBeInTheDocument();
  });

  it('makes a token with everything ticked but what was unticked, and shows it once', async () => {
    const user = userEvent.setup();
    const fetch = open({ connections: [] });
    await user.click(await screen.findByRole('button', { name: 'Create token' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Create token' }));
    const ticks = dialog.getAllByRole('checkbox');
    expect(ticks).toHaveLength(6);
    for (const tick of ticks) expect(tick).toBeChecked();

    await user.type(dialog.getByLabelText('Name'), 'Workshop laptop');
    await user.click(dialog.getByRole('checkbox', { name: /^Orders/ }));
    // Whose order it is means nothing without the orders.
    expect(dialog.getByRole('checkbox', { name: /^Customers/ })).not.toBeChecked();
    expect(dialog.getByRole('checkbox', { name: /^Customers/ })).toBeDisabled();
    await user.click(dialog.getByRole('button', { name: 'Create token' }));

    const fresh = await screen.findByRole('region', { name: 'Copy your new token now' });
    expect(fresh).toHaveTextContent('pbt_cat-wand-secret');
    expect(fetch.calls).toContainEqual({
      method: 'POST',
      path: '/api/ai-clients/tokens',
      body: { name: 'Workshop laptop', parts: ['printers', 'production', 'people', 'stock'] },
    });
    await user.click(within(fresh).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByText('pbt_cat-wand-secret')).toBeNull());
    expect(await screen.findByText('Workshop laptop')).toBeInTheDocument();
  });

  it('offers only the parts the person may see, and makes no token without one', async () => {
    const user = userEvent.setup();
    const fetch = open({ connections: [], parts: ['printers', 'stock'] });
    await user.click(await screen.findByRole('button', { name: 'Create token' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Create token' }));
    expect(dialog.getAllByRole('checkbox')).toHaveLength(2);
    await user.type(dialog.getByLabelText('Name'), 'Workshop laptop');
    for (const tick of dialog.getAllByRole('checkbox')) await user.click(tick);
    expect(dialog.getByRole('button', { name: 'Create token' })).toBeDisabled();
    expect(fetch.calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('speaks Ukrainian', async () => {
    open({ language: 'uk' });
    expect(await screen.findByRole('tab', { name: 'ШІ-клієнти' })).toBeInTheDocument();
    expect(
      await screen.findByText(
        'Бачить: принтери, черги й друк, замовлення, замовники, люди, котушки й каталог',
      ),
    ).toBeInTheDocument();
  });
});
