import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, within } from '@testing-library/react';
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

const admin = me({ roles: ['admin'], permissions: ['users.manage', 'printers.view'] });

const USERS = [
  {
    id: admin.id,
    username: 'whiskers',
    roles: ['admin'],
    permissions: ['users.manage'],
    createdAt: '2026-10-20T10:00:00.000Z',
    awaitingRoleSince: null,
    googleEmail: 'whiskers@catfarm.example',
  },
  {
    id: '00000000-0000-4000-8000-0000000000c5',
    username: 'luna.cat',
    roles: [],
    permissions: [],
    createdAt: '2026-11-16T09:00:00.000Z',
    awaitingRoleSince: '2026-11-16T09:00:00.000Z',
    googleEmail: 'luna.cat@catfarm.example',
  },
  {
    id: '00000000-0000-4000-8000-0000000000c6',
    username: 'tiger',
    roles: [],
    permissions: [],
    createdAt: '2026-10-21T10:00:00.000Z',
    awaitingRoleSince: null,
    googleEmail: null,
  },
];

function serve() {
  return fakeFetch((_method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: admin };
    if (path === '/api/users') return { status: 200, body: USERS };
    if (path === '/api/roles') return { status: 200, body: [] };
    if (path === '/api/printers') return { status: 200, body: [] };
    return { status: 404, body: { error: 'Not found' } };
  });
}

describe('users waiting for a role on the Access page', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('marks who waits for a role and shows the linked Google address', async () => {
    render(
      <App
        fetch={serve()}
        clock={clock}
        history={createMemoryHistory({ initialEntries: ['/access'] })}
      />,
    );

    const luna = (await screen.findByText('luna.cat')).closest('tr') as HTMLElement;
    expect(within(luna).getByText('Waiting for a role')).toBeInTheDocument();
    expect(within(luna).getByText('luna.cat@catfarm.example')).toBeInTheDocument();
    const whiskers = screen
      .getByText('whiskers', { selector: 'td *, td' })
      .closest('tr') as HTMLElement;
    expect(within(whiskers).getByText('whiskers@catfarm.example')).toBeInTheDocument();
    expect(within(whiskers).queryByText('Waiting for a role')).not.toBeInTheDocument();
    // Roles taken away by an admin are not a wait.
    const tiger = screen.getByText('tiger').closest('tr') as HTMLElement;
    expect(within(tiger).queryByText('Waiting for a role')).not.toBeInTheDocument();
  });

  it('counts them on the Access link', async () => {
    render(
      <App
        fetch={serve()}
        clock={clock}
        history={createMemoryHistory({ initialEntries: ['/'] })}
      />,
    );

    const links = await screen.findAllByRole('link', { name: 'Access, 1 waiting for a role' });
    expect(links.length).toBeGreaterThan(0);
  });
});
